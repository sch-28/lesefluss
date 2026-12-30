import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { and, eq } from "drizzle-orm";
import { connectorWrite, type WriteAnswer, type WriteBody } from "../connectors/connector-write";
import { hasOwnFile } from "../connectors/file-location";
import { fingerprintRemoteFile } from "../connectors/remote-file";
import { storageSourceFor } from "../connectors/storage-import";
import type { StorageFile, StorageSource } from "../connectors/storage-source";
import { getBook, updateBook } from "../db/queries/books";
import { books } from "../db/schema";
import { getDesktopBridge } from "../desktop";
import { nameOfPath, openOriginal } from "../originals";
import { serverNow } from "../sync/server-clock";
import { addPendingRemoval, type StoredObject } from "./pending-removals";

/** One part of a multipart upload; a smaller file goes in one request. S3 wants parts of 5 MB or more. */
export const MOVE_PART_BYTES = 16 * 1024 * 1024;
/** "Name (2)" up to "Name (20)"; past that the folder is someone's archive of this title. */
const MAX_NAME_TRIES = 20;
const MAX_TITLE_CHARS = 120;

export type MoveStep = "writing" | "checking";
export type MoveProgress = { step: MoveStep; done: number; total: number };

export type ConnectionMoveOptions = {
	/** False also removes this device's file once a push carried the move. */
	keepDeviceCopy: boolean;
	/** The file at the book's old place in another connection, which the user asked to remove. */
	oldFile?: StoredObject;
	/** A folder `list` gave (a key prefix under the root); the root when absent or no longer inside it. */
	folder?: string;
	signal?: AbortSignal;
	onProgress?: (progress: MoveProgress) => void;
};

/** The device file as write bodies: Android and the desktop name a range the shell reads itself. */
export type DeviceFile = {
	size: number;
	part(offset: number, length: number): Promise<WriteBody>;
};

export type MoveDeps = {
	openDeviceFile(filePath: string): Promise<DeviceFile>;
	source(connectionId: string): Promise<StorageSource>;
	write(
		connectionId: string,
		op: Parameters<typeof connectorWrite>[1],
		body: WriteBody,
	): Promise<WriteAnswer>;
	rePoint(bookId: string, connectionId: string, key: string): Promise<void>;
	pushSync(): Promise<void>;
};

async function openDeviceFile(filePath: string): Promise<DeviceFile> {
	const name = nameOfPath(filePath);
	if (Capacitor.isNativePlatform()) {
		const [{ uri }, { size }] = await Promise.all([
			Filesystem.getUri({ path: filePath, directory: Directory.Data }),
			Filesystem.stat({ path: filePath, directory: Directory.Data }),
		]);
		const path = decodeURIComponent(uri.replace(/^file:\/\//, ""));
		return { size, part: async (offset, length) => ({ nativeFile: { path, offset, length } }) };
	}
	const bytes = await openOriginal(filePath);
	if (getDesktopBridge() && name)
		return {
			size: bytes.size,
			part: async (offset, length) => ({ original: { name, offset, length } }),
		};
	return {
		size: bytes.size,
		part: async (offset, length) => ({ bytes: await bytes.read(offset, length) }),
	};
}

export async function rePointBook(bookId: string, connectionId: string, key: string) {
	await updateBook(
		bookId,
		{ sourceConnectorId: connectionId, sourcePath: key, placeUpdatedAt: serverNow() },
		undefined,
		{ isDeviceLocal: true, onlyIf: and(eq(books.deleted, false), eq(books.isCopy, false)) },
	);
}

const defaultDeps: MoveDeps = {
	openDeviceFile,
	source: storageSourceFor,
	write: connectorWrite,
	rePoint: rePointBook,
	async pushSync() {
		const { pushSync } = await import("../sync");
		await pushSync();
	},
};

const failed = (code: string) => new Error(code);
const TAKEN = "MOVE_NAME_TAKEN";

/** A file name a bucket and a desktop both take, from the book's title. */
export function fileNameFor(title: string, extension: string, n = 1): string {
	const base =
		title
			// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
			.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.replace(/^\.+/, "")
			.slice(0, MAX_TITLE_CHARS)
			.trim() || "Book";
	return n === 1 ? `${base}.${extension}` : `${base} (${n}).${extension}`;
}

const succeeded = (answer: WriteAnswer) => answer.status >= 200 && answer.status <= 299;

/** Another write took the name since `placeFor` found it free: 412, or 409 while that write is still under way. */
const nameTaken = (answer: WriteAnswer) => answer.status === 412 || answer.status === 409;

/** A storage that cannot store only-if-new; it gets the plain write, as before LESE-413.2. */
const conditionUnsupported = (answer: WriteAnswer) =>
	answer.status === 501 || /<Code>NotImplemented<\/Code>/.test(answer.body);

function writeFailed(answer: WriteAnswer): Error {
	const code = /<Code>([^<]*)<\/Code>/.exec(answer.body)?.[1];
	return failed(
		answer.status === 403 && (!code || code === "AccessDenied")
			? "MOVE_REFUSED"
			: "MOVE_WRITE_FAILED",
	);
}

function fileIn(source: StorageSource, key: string): StorageFile {
	const name = key.slice(key.lastIndexOf("/") + 1);
	const file = source.fileAt(key, name);
	if (!file) throw failed("MOVE_REFUSED");
	return file;
}

function folderIn(source: StorageSource, folder: string | undefined): string {
	if (!folder?.endsWith("/") || !folder.startsWith(source.root)) return source.root;
	return source.folderPath(folder) === null ? source.root : folder;
}

/**
 * The key the book goes to: its name in the connection's folder, or "Name (2)"
 * and on while another file holds the name. A file there with the book's own
 * fingerprint is the book already: it is reused, never written over.
 */
async function placeFor(
	source: StorageSource,
	folder: string,
	name: (n: number) => string,
	sha256: string,
	size: number,
	from: number,
	signal?: AbortSignal,
): Promise<{ key: string; n: number; isThere: boolean }> {
	for (let n = from; n <= MAX_NAME_TRIES; n++) {
		const key = `${folder}${name(n)}`;
		const file = fileIn(source, key);
		let existing: number | null;
		try {
			existing = await source.sizeOf(file);
		} catch (err) {
			if (err instanceof Error && err.message === "SOURCE_NOT_FOUND")
				return { key, n, isThere: false };
			throw err;
		}
		if (existing !== null && existing !== size) continue;
		const there = await fingerprintRemoteFile(source, file, { signal });
		if (there.sha256 === sha256) return { key, n, isThere: true };
	}
	throw failed("MOVE_NO_FREE_NAME");
}

/** "taken" when another write got the key first; a storage without only-if-new gets a plain write. */
async function writeFile(
	deps: MoveDeps,
	connectionId: string,
	key: string,
	file: DeviceFile,
	{ signal, onProgress }: Pick<ConnectionMoveOptions, "signal" | "onProgress">,
): Promise<"stored" | "taken"> {
	const total = file.size;
	onProgress?.({ step: "writing", done: 0, total });
	if (total <= MOVE_PART_BYTES) {
		const put = async (ifNoneMatch: boolean) =>
			deps.write(
				connectionId,
				{ op: "putObject", key, size: total, ...(ifNoneMatch && { ifNoneMatch }) },
				await file.part(0, total),
			);
		let answer = await put(true);
		if (nameTaken(answer)) return "taken";
		if (conditionUnsupported(answer)) answer = await put(false);
		if (!succeeded(answer)) throw writeFailed(answer);
		onProgress?.({ step: "writing", done: total, total });
		return "stored";
	}
	const created = await deps.write(connectionId, { op: "createMultipartUpload", key }, null);
	const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(created.body)?.[1];
	if (!succeeded(created) || !uploadId) throw writeFailed(created);
	try {
		const parts: { partNumber: number; etag: string }[] = [];
		for (let offset = 0; offset < total; offset += MOVE_PART_BYTES) {
			if (signal?.aborted) throw failed("CANCELLED");
			const length = Math.min(MOVE_PART_BYTES, total - offset);
			const partNumber = parts.length + 1;
			const sent = await deps.write(
				connectionId,
				{ op: "uploadPart", key, uploadId, partNumber, size: length },
				await file.part(offset, length),
			);
			if (!succeeded(sent) || !sent.etag) throw writeFailed(sent);
			parts.push({ partNumber, etag: sent.etag });
			onProgress?.({ step: "writing", done: offset + length, total });
		}
		const complete = (ifNoneMatch: boolean) =>
			deps.write(
				connectionId,
				{
					op: "completeMultipartUpload",
					key,
					uploadId,
					parts,
					...(ifNoneMatch && { ifNoneMatch }),
				},
				null,
			);
		let done = await complete(true);
		if (nameTaken(done)) throw failed(TAKEN);
		if (conditionUnsupported(done)) done = await complete(false);
		// S3 can answer 200 with an error in the body once the parts are joined.
		if (!succeeded(done) || /<Error>/.test(done.body)) throw writeFailed(done);
		return "stored";
	} catch (err) {
		await deps
			.write(connectionId, { op: "abortMultipartUpload", key, uploadId }, null)
			.catch(() => {});
		if (err instanceof Error && err.message === TAKEN) return "taken";
		throw err;
	}
}

/**
 * This device's file into the user's own connection (LESE-397.3). Write, then
 * read back: only a file whose fingerprint is the book's is pointed at, and
 * the old copies go only once a push carried the new place. A stop anywhere
 * before the re-point leaves the book where it was.
 */
export async function moveToConnection(
	bookId: string,
	connectionId: string,
	{ keepDeviceCopy, oldFile, folder, signal, onProgress }: ConnectionMoveOptions,
	deps: MoveDeps = defaultDeps,
): Promise<"moved"> {
	const book = await getBook(bookId);
	if (!book || !hasOwnFile(book)) throw failed("MOVE_GONE");
	const sha256 = book.sourceSha256;
	const extension = book.originalFormat;
	if (!book.filePath || !sha256 || !extension) throw failed("MOVE_NO_FILE");
	const file = await deps.openDeviceFile(book.filePath);
	const source = await deps.source(connectionId);
	if (source.kind !== "s3") throw failed("MOVE_REFUSED");

	const into = folderIn(source, folder);
	const name = (n: number) => fileNameFor(book.title, extension, n);
	let place = await placeFor(source, into, name, sha256, file.size, 1, signal);
	while (
		!place.isThere &&
		(await writeFile(deps, connectionId, place.key, file, { signal, onProgress })) === "taken"
	) {
		if (signal?.aborted) throw failed("CANCELLED");
		place = await placeFor(source, into, name, sha256, file.size, place.n + 1, signal);
	}
	const { key, isThere } = place;
	if (!isThere) {
		const written = await fingerprintRemoteFile(source, fileIn(source, key), {
			signal,
			onBytes: (done, total) => onProgress?.({ step: "checking", done, total }),
		}).catch((err: unknown) => {
			if (err instanceof Error && err.message === "CANCELLED") throw err;
			throw failed("MOVE_CHECK_FAILED");
		});
		// Never removed: on a storage that ignores only-if-new, the file there may be another book's.
		if (written.sha256 !== sha256) throw failed("MOVE_MISMATCH");
	}
	if (signal?.aborted) throw failed("CANCELLED");

	await deps.rePoint(bookId, connectionId, key);
	await addPendingRemoval({
		bookId,
		connectionId,
		sha256,
		device: !keepDeviceCopy,
		...(oldFile ? { oldFile } : {}),
	});
	// The old copy goes once a push carried the new place (`runPendingRemovals`); a failed one leaves it for the next.
	await deps.pushSync().catch(() => {});
	return "moved";
}
