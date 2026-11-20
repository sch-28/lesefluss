import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { log } from "../../utils/log";
import { readOriginalFile } from "../book-import/sources/read-file";
import { hasOpfsApi } from "../db/driver/web/opfs-layout";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { nativeBackend } from "./native";
import {
	nameOfPath,
	ORIGINALS_DIR,
	type OriginalsBackend,
	originalName,
	pathOfName,
	sha256OfBytes,
} from "./paths";
import { webBackend } from "./web";

export { nameOfPath, sha256OfBytes } from "./paths";
export { webBackend } from "./web";

/** Null on a web build without OPFS, which then keeps no originals. */
export function platformBackend(): OriginalsBackend | null {
	if (Capacitor.isNativePlatform()) return nativeBackend;
	return hasOpfsApi() ? webBackend : null;
}

export function canKeepOriginals(): boolean {
	return platformBackend() !== null;
}

/**
 * Saves writing or about to record each name, counted, so the sweep and a
 * release never take a file between its write and the row that references it.
 */
const holds = new Map<string, number>();

function hold(name: string): () => void {
	holds.set(name, (holds.get(name) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holds.get(name) ?? 1) - 1;
		if (left > 0) holds.set(name, left);
		else holds.delete(name);
	};
}

/** One write or removal per name at a time, so two saves of one file never interleave. */
const queues = new Map<string, Promise<unknown>>();

function serialized<T>(name: string, task: () => Promise<T>): Promise<T> {
	const run = (queues.get(name) ?? Promise.resolve()).then(task, task);
	const tail = run.catch(() => {});
	queues.set(name, tail);
	void tail.then(() => {
		if (queues.get(name) === tail) queues.delete(name);
	});
	return run;
}

/**
 * A file younger than this survives the sweep even when no row names it yet:
 * another tab (web) may be between its write and its row update.
 */
const SWEEP_MIN_AGE_MS = 10 * 60 * 1000;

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
			if (!(await backend.has(name))) await backend.write(name, bytes);
		});
	} catch (err) {
		done();
		throw err;
	}
	return { filePath: pathOfName(name), sha256, name, done };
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
		if (holds.has(name)) return;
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
		if (referenced.has(file.name) || holds.has(file.name)) continue;
		if (now - file.modifiedAt < SWEEP_MIN_AGE_MS) continue;
		try {
			await serialized(file.name, () => backend.remove(file.name));
			removed++;
		} catch (err) {
			log.warn("originals", `sweep could not remove ${file.name}:`, err);
		}
	}
	return removed;
}

const LEGACY_DIR = "books";

async function moveLegacyFile(bookId: string, legacyPath: string): Promise<void> {
	const bytes = await readOriginalFile(legacyPath);
	const sha256 = await sha256OfBytes(bytes);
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
			if (await nativeBackend.has(name)) {
				// The row points at the shared entry before the legacy copy goes.
				await record();
				await Filesystem.deleteFile({ path: legacyPath, directory: Directory.Data }).catch(
					() => {},
				);
				return;
			}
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
	for (const row of await queries.getLegacyOriginalRows()) {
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
	if (failed === 0) {
		await Filesystem.rmdir({ path: LEGACY_DIR, directory: Directory.Data, recursive: true }).catch(
			() => {},
		);
	}
	return { moved, failed };
}

/** Moves legacy files first, so the sweep sees their new names. */
export async function maintainOriginals(): Promise<void> {
	try {
		const { moved, failed } = await moveLegacyOriginals();
		if (moved || failed) log("originals", `legacy move: ${moved} moved, ${failed} kept`);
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
