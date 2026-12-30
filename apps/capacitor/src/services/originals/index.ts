import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { and, eq, isNull } from "drizzle-orm";
import { log } from "../../utils/log";
import { hasOpfsApi } from "../db/driver/web/opfs-layout";
import { queries } from "../db/queries";
import { type Book, books } from "../db/schema";
import { getDesktopBridge } from "../desktop";
import { cachedSource } from "./block-cache";
import { desktopBackend } from "./desktop";
import { hold, isHeld, serialized } from "./locks";
import { dataFileSize, nativeBackend, openDataFile } from "./native";
import {
	type ByteSource,
	createSha256,
	isPartName,
	nameOfPath,
	ORIGINALS_DIR,
	type OriginalsBackend,
	originalName,
	pathOfName,
	sha256OfBytes,
} from "./paths";
import type { StreamedPart } from "./stream";
import { webBackend } from "./web";

export { nameOfPath, sha256OfBytes } from "./paths";
export { webBackend } from "./web";

/** Null on a web build without OPFS, which then keeps no originals. */
export function platformBackend(): OriginalsBackend | null {
	if (Capacitor.isNativePlatform()) return nativeBackend;
	if (getDesktopBridge()) return desktopBackend;
	return hasOpfsApi() ? webBackend : null;
}

/**
 * A book's original read by ranges through the block cache. A pre-3.0
 * `books/` path on Android is read in place until the move takes it.
 */
export async function openOriginal(filePath: string): Promise<ByteSource> {
	const name = nameOfPath(filePath);
	if (name === null && Capacitor.isNativePlatform())
		return cachedSource(await openDataFile(filePath));
	const backend = platformBackend();
	if (name === null || !backend) throw new Error("FILE_READ_FAILED");
	return cachedSource(await backend.open(name));
}

/** The byte size of a book's kept file, or null where this device does not hold it. */
export async function originalFileSize(filePath: string): Promise<number | null> {
	const name = nameOfPath(filePath);
	const backend = platformBackend();
	try {
		const size =
			name !== null
				? ((await backend?.size(name)) ?? 0)
				: Capacitor.isNativePlatform()
					? await dataFileSize(filePath)
					: 0;
		return size > 0 ? size : null;
	} catch {
		return null;
	}
}

export function canKeepOriginals(): boolean {
	return platformBackend() !== null;
}

/**
 * A file younger than this survives the sweep even when no row names it yet:
 * another tab (web) may be between its write and its row update.
 */
const SWEEP_MIN_AGE_MS = 10 * 60 * 1000;

/** A write that stopped (crash, kill, full disk) leaves its `.part`; a running one keeps touching it. */
const PART_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const BLOCK_BYTES = 256 * 1024;

function* blocksOf(bytes: ArrayBuffer): Generator<Uint8Array> {
	for (let offset = 0; offset < bytes.byteLength; offset += BLOCK_BYTES) {
		yield new Uint8Array(bytes, offset, Math.min(BLOCK_BYTES, bytes.byteLength - offset));
	}
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * SHA-256 of a `size`-byte file read in blocks, yielding to the event loop
 * between them, so a large file never sits in memory or blocks the UI.
 */
export async function sha256OfRanges(
	size: number,
	readRange: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<string> {
	const hasher = createSha256();
	for (let offset = 0; offset < size; offset += BLOCK_BYTES) {
		hasher.update(await readRange(offset, Math.min(BLOCK_BYTES, size - offset)));
		await nextTask();
	}
	return hasher.hex();
}

/**
 * Write `chunks` to `name` through a `.part` file that is renamed into place
 * only once complete and equal to `sha256`. Call under `serialized(name)`.
 */
export async function writeOriginal(
	backend: OriginalsBackend,
	name: string,
	chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
	sha256: string,
	{ replace = false }: { replace?: boolean } = {},
): Promise<void> {
	const writer = await backend.begin();
	try {
		const hasher = createSha256();
		for await (const chunk of chunks) {
			hasher.update(chunk);
			await writer.append(chunk);
		}
		if (hasher.hex() !== sha256) throw new Error("ORIGINAL_HASH_MISMATCH");
		if (replace && (await backend.has(name))) await backend.remove(name);
		await writer.commit(name);
	} catch (err) {
		await writer.abort();
		throw err;
	}
}

export type KeptOriginal = { filePath: string; sha256: string; name: string };

/**
 * Store `bytes` under their hash, reusing an existing entry with the same
 * content. The caller records the result on the row, then calls `done`.
 */
export async function keepOriginal(
	bytes: ArrayBuffer,
	extension: string,
	backend: OriginalsBackend,
): Promise<KeptOriginal & { done: () => void }> {
	const sha256 = await sha256OfBytes(bytes);
	const name = originalName(sha256, extension);
	const done = hold(name);
	try {
		await serialized(name, async () => {
			if (await backend.has(name, bytes.byteLength)) return;
			// A file of the wrong size under the hash name is damaged: replace it.
			if (await backend.has(name)) await backend.remove(name);
			await writeOriginal(backend, name, blocksOf(bytes), sha256);
		});
	} catch (err) {
		done();
		throw err;
	}
	return { filePath: pathOfName(name), sha256, name, done };
}

/** A file that arrives in pieces under a hash it claims, as a backup holds one. */
export type ClaimedOriginal = {
	sha256: string;
	size: number;
	extension: string;
	chunks: () => AsyncIterable<Uint8Array>;
};

/**
 * Same contract as `keepOriginal`, for bytes that never sit in memory whole:
 * they land under the claimed hash only when they hash to it.
 */
export async function keepClaimedOriginal(
	original: ClaimedOriginal,
	backend: OriginalsBackend,
): Promise<KeptOriginal & { done: () => void }> {
	const { sha256, size } = original;
	const name = originalName(sha256, original.extension);
	const done = hold(name);
	try {
		await serialized(name, async () => {
			if (await backend.has(name, size)) return;
			// Hash and size are the backup's claim: a file under this name goes only once the new bytes proved it.
			await writeOriginal(backend, name, original.chunks(), sha256, { replace: true });
		});
	} catch (err) {
		done();
		throw err;
	}
	return { filePath: pathOfName(name), sha256, name, done };
}

/**
 * Give a streamed part its hash name, or drop it when that entry already
 * holds the same content. Same contract as `keepOriginal`.
 */
export async function adoptPart(
	part: StreamedPart,
	extension: string,
	backend: OriginalsBackend,
): Promise<KeptOriginal & { done: () => void }> {
	const name = originalName(part.sha256, extension);
	const done = hold(name);
	try {
		await serialized(name, async () => {
			if (await backend.has(name, part.size)) {
				await part.discard();
				return;
			}
			if (await backend.has(name)) await backend.remove(name);
			await part.commit(name);
		});
	} catch (err) {
		done();
		await part.discard().catch(() => {});
		throw err;
	}
	return { filePath: pathOfName(name), sha256: part.sha256, name, done };
}

/**
 * Delete the stored file at `filePath` unless a live book other than
 * `exceptBookId` still uses it.
 */
export async function releaseOriginal(
	filePath: string,
	exceptBookId: string | null,
	backend: OriginalsBackend | null = platformBackend(),
): Promise<void> {
	if (!backend) return;
	const name = nameOfPath(filePath);
	if (!name) {
		if (!Capacitor.isNativePlatform()) return;
		if ((await queries.countLiveBooksUsingFile(filePath, exceptBookId)) > 0) return;
		await Filesystem.deleteFile({ path: filePath, directory: Directory.Data });
		return;
	}
	await serialized(name, async () => {
		if (isHeld(name)) return;
		if ((await queries.countLiveBooksUsingFile(filePath, exceptBookId)) > 0) return;
		await backend.remove(name);
	});
}

/**
 * Remove stored originals no live book references: a tombstone pulled from
 * sync drops the row without touching its file. Returns how many it removed.
 */
export async function sweepOriginals(
	backend: OriginalsBackend | null = platformBackend(),
	now = Date.now(),
): Promise<number> {
	if (!backend) return 0;
	const referenced = new Set(
		(await queries.getLiveOriginalPaths()).flatMap((path) => nameOfPath(path) ?? []),
	);
	let removed = 0;
	for (const file of await backend.list()) {
		const isPart = isPartName(file.name);
		if (now - file.modifiedAt < (isPart ? PART_MAX_AGE_MS : SWEEP_MIN_AGE_MS)) continue;
		if (referenced.has(file.name) || isHeld(file.name)) continue;
		try {
			const gone = isPart
				? await backend.remove(file.name).then(() => true)
				: await serialized(file.name, async () => {
						// An import or a book open may have taken the name since the list.
						if (isHeld(file.name)) return false;
						if ((await queries.countLiveBooksUsingFile(pathOfName(file.name), null)) > 0)
							return false;
						await backend.remove(file.name);
						return true;
					});
			if (gone) removed++;
		} catch (err) {
			log.warn("originals", `sweep could not remove ${file.name}:`, err);
		}
	}
	return removed;
}

const LEGACY_DIR = "books";

async function moveLegacyFile(bookId: string, legacyPath: string): Promise<void> {
	const file = await openDataFile(legacyPath);
	const size = file.size;
	const sha256 = await sha256OfRanges(size, (offset, length) => file.read(offset, length));
	const extension = legacyPath.slice(legacyPath.lastIndexOf(".") + 1);
	const name = originalName(sha256, extension);
	const record = () =>
		queries.updateBook(
			bookId,
			{ filePath: pathOfName(name), originalSha256: sha256, originalFormat: extension },
			Date.now(),
			{ isDeviceLocal: true },
		);
	const done = hold(name);
	try {
		await serialized(name, async () => {
			if (await nativeBackend.has(name, size)) {
				// The row points at the shared entry before the legacy copy goes.
				await record();
				await Filesystem.deleteFile({ path: legacyPath, directory: Directory.Data }).catch(
					() => {},
				);
				return;
			}
			// A damaged entry under the hash name gives way to the complete legacy copy.
			if (await nativeBackend.has(name)) await nativeBackend.remove(name);
			await Filesystem.mkdir({
				path: ORIGINALS_DIR,
				directory: Directory.Data,
				recursive: true,
			}).catch(() => {});
			await Filesystem.rename({
				from: legacyPath,
				to: pathOfName(name),
				directory: Directory.Data,
			});
			try {
				await record();
			} catch (err) {
				await Filesystem.rename({
					from: pathOfName(name),
					to: legacyPath,
					directory: Directory.Data,
				}).catch(() => {});
				throw err;
			}
		});
	} finally {
		done();
	}
}

/**
 * Move pre-3.0 `books/<id>.<ext>` files into the content-addressed store and
 * record their hash. Native only: the web build never kept originals before.
 * A file that cannot be read keeps its old path, which still opens.
 */
export async function moveLegacyOriginals(): Promise<{ moved: number; failed: number }> {
	if (!Capacitor.isNativePlatform()) return { moved: 0, failed: 0 };
	let moved = 0;
	let failed = 0;
	const rows = await queries.getLegacyOriginalRows();
	for (const row of rows) {
		try {
			if (row.deleted) {
				// Before 3.0 a delete unlinked the file but kept the path on the tombstone.
				await Filesystem.deleteFile({ path: row.filePath, directory: Directory.Data }).catch(
					() => {},
				);
				await queries.updateBook(row.id, { filePath: null }, Date.now(), { isDeviceLocal: true });
				continue;
			}
			await moveLegacyFile(row.id, row.filePath);
			moved++;
		} catch (err) {
			failed++;
			log.warn("originals", `legacy move kept ${row.filePath}:`, err);
		}
	}
	// Only on the start that empties it: an rmdir of the missing folder logs a native error every start.
	if (rows.length > 0 && failed === 0) {
		await Filesystem.rmdir({ path: LEGACY_DIR, directory: Directory.Data, recursive: true }).catch(
			() => {},
		);
	}
	return { moved, failed };
}

/**
 * Record the fingerprint of stored originals whose row has none, one file at a
 * time. A row is written only after its whole file is hashed, so a stop
 * leaves it empty and the next start hashes it again.
 */
export async function fillMissingFingerprints(
	backend: OriginalsBackend | null = platformBackend(),
): Promise<number> {
	if (!backend) return 0;
	let filled = 0;
	for (const row of await queries.getUnhashedOriginalRows()) {
		const name = nameOfPath(row.filePath);
		if (!name) continue;
		try {
			const file = await backend.open(name);
			const sha256 = await sha256OfRanges(file.size, (offset, length) => file.read(offset, length));
			// The name carries the hash it was stored under; a different one means the file is damaged.
			if (!name.startsWith(`${sha256}.`)) {
				log.warn("originals", `fingerprint of ${name} does not match its name`);
				continue;
			}
			await queries.updateBook(row.id, { originalSha256: sha256 }, Date.now(), {
				isDeviceLocal: true,
				onlyIf: and(eq(books.filePath, row.filePath), isNull(books.originalSha256)),
			});
			filled++;
		} catch (err) {
			log.warn("originals", `fingerprint of ${name} not filled:`, err);
		}
	}
	return filled;
}

/** Moves legacy files first, so the sweep sees their new names. */
export async function maintainOriginals(): Promise<void> {
	try {
		const { moved, failed } = await moveLegacyOriginals();
		if (moved || failed) log("originals", `legacy move: ${moved} moved, ${failed} kept`);
		const filled = await fillMissingFingerprints();
		if (filled) log("originals", `fingerprints filled for ${filled} originals`);
		// A failed move may have left a moved file its row does not name yet.
		if (failed > 0) return;
		const removed = await sweepOriginals();
		if (removed) log("originals", `sweep removed ${removed} unreferenced originals`);
	} catch (err) {
		log.warn("originals", "maintenance failed:", err);
	}
}

export type EditionMatch = "same" | "changed" | "unknown";

/**
 * Whether freshly downloaded bytes are the edition `book` was imported from.
 * "unknown" when the book has no recorded hash (txt, or imported before 3.0
 * and not moved yet), so a caller must not treat it as a new edition.
 */
export async function compareEdition(
	book: Pick<Book, "originalSha256">,
	bytes: ArrayBuffer,
): Promise<EditionMatch> {
	if (!book.originalSha256) return "unknown";
	return (await sha256OfBytes(bytes)) === book.originalSha256 ? "same" : "changed";
}

/** Off the start-up path: the opening reader reads its original first. */
const MAINTENANCE_DELAY_MS = 8000;

let maintenanceStarted = false;

export function startOriginalsMaintenance(): void {
	if (maintenanceStarted) return;
	maintenanceStarted = true;
	setTimeout(() => void maintainOriginals(), MAINTENANCE_DELAY_MS);
}
