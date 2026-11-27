import { arrayBufferToBase64, base64ToArrayBuffer } from "@lesefluss/book-import/utils/encoding";
import { backupDirectory, hasOpfsApi } from "../db/driver/web/opfs-layout";
import { ZipWriter } from "./zip";

/**
 * The byte-heavy half of a backup (JSON encoding, base64 decoding, CRC, deflate
 * and the archive's output), kept free of DB and Capacitor imports so it runs
 * in `archive.worker.ts`, or in-thread where no worker can be started.
 */

/** "file": the archive ends as one Blob (an OPFS file where possible); "base64": it leaves in base64 pieces for Capacitor's Filesystem. */
export type ArchiveFormat = "file" | "base64";

export type EntryPayload =
	| { kind: "json"; value: unknown }
	| { kind: "text"; value: string }
	| { kind: "bytes"; value: Uint8Array }
	| { kind: "dataUrl"; value: string };

export type ArchiveRequest =
	| { type: "open"; fileName: string; format: ArchiveFormat; modified: number }
	| { type: "add"; path: string; payload: EntryPayload; compress: boolean }
	| { type: "begin"; path: string }
	| { type: "append"; bytes: Uint8Array }
	| { type: "end" }
	| { type: "finish" }
	| { type: "abort" };

/** `pieces`: base64 output produced by this request, in order; `file`: the finished archive. */
export type ArchiveReply = { bytes: number; pieces: string[]; file?: Blob };

/**
 * A multiple of 3, so every piece base64-encodes without interior padding and the
 * appended pieces decode back into one valid file.
 */
export const BASE64_PIECE_BYTES = 3 * 1024 * 1024;

/** Folding parts into a Blob every few MB lets the browser page a large archive out to disk. */
const MEMORY_FOLD_BYTES = 8 * 1024 * 1024;

interface ByteOutput {
	write(chunk: Uint8Array): void;
	/** Base64 pieces ready since the last call. */
	drain(): string[];
	close(): Promise<Blob | undefined>;
	abort(): Promise<void>;
}

const encoder = new TextEncoder();

function entryBytes(payload: EntryPayload): Uint8Array {
	switch (payload.kind) {
		case "json":
			return encoder.encode(JSON.stringify(payload.value));
		case "text":
			return encoder.encode(payload.value);
		case "bytes":
			return payload.value;
		case "dataUrl":
			return new Uint8Array(
				base64ToArrayBuffer(payload.value.slice(payload.value.indexOf(",") + 1)),
			);
	}
}

export function base64Output(pieceBytes = BASE64_PIECE_BYTES): ByteOutput {
	let pending: Uint8Array[] = [];
	let pendingBytes = 0;
	let ready: string[] = [];

	const take = (count: number): Uint8Array => {
		const out = new Uint8Array(count);
		let filled = 0;
		while (filled < count) {
			const head = pending[0];
			const need = count - filled;
			if (head.length <= need) {
				out.set(head, filled);
				filled += head.length;
				pending.shift();
			} else {
				out.set(head.subarray(0, need), filled);
				pending[0] = head.subarray(need);
				filled += need;
			}
		}
		pendingBytes -= count;
		return out;
	};
	const piece = (count: number) =>
		ready.push(arrayBufferToBase64(take(count).buffer as ArrayBuffer));

	return {
		write(chunk) {
			pending.push(chunk);
			pendingBytes += chunk.length;
			while (pendingBytes >= pieceBytes) piece(pieceBytes);
		},
		drain() {
			const out = ready;
			ready = [];
			return out;
		},
		async close() {
			if (pendingBytes > 0) piece(pendingBytes);
			return undefined;
		},
		async abort() {
			pending = [];
			ready = [];
		},
	};
}

export function memoryOutput(): ByteOutput {
	const blobs: Blob[] = [];
	let parts: Uint8Array[] = [];
	let partBytes = 0;
	const fold = () => {
		if (parts.length === 0) return;
		blobs.push(new Blob(parts as BlobPart[]));
		parts = [];
		partBytes = 0;
	};
	return {
		write(chunk) {
			parts.push(chunk);
			partBytes += chunk.length;
			if (partBytes >= MEMORY_FOLD_BYTES) fold();
		},
		drain: () => [],
		async close() {
			fold();
			const file = new Blob(blobs);
			blobs.length = 0;
			return file;
		},
		async abort() {
			parts = [];
			blobs.length = 0;
		},
	};
}

type SyncAccessHandle = {
	write(data: Uint8Array, options: { at: number }): number;
	flush(): void;
	close(): void;
};
type SyncFileHandle = FileSystemFileHandle & {
	createSyncAccessHandle(): Promise<SyncAccessHandle>;
};

/** Only dedicated workers can open a sync access handle; elsewhere this resolves null. */
async function opfsOutput(fileName: string): Promise<ByteOutput | null> {
	if (!hasOpfsApi()) return null;
	try {
		const dir = await backupDirectory(true);
		if (!dir) return null;
		await clearDirectory(dir);
		const handle = (await dir.getFileHandle(fileName, { create: true })) as SyncFileHandle;
		if (typeof handle.createSyncAccessHandle !== "function") return null;
		const access = await handle.createSyncAccessHandle();
		let at = 0;
		let open = true;
		const release = () => {
			if (!open) return;
			open = false;
			access.close();
		};
		return {
			write(chunk) {
				at += access.write(chunk, { at });
			},
			drain: () => [],
			async close() {
				access.flush();
				release();
				return handle.getFile();
			},
			async abort() {
				release();
				await dir.removeEntry(fileName).catch(() => undefined);
			},
		};
	} catch {
		return null;
	}
}

/** One backup at a time, so whatever is left in the directory is an earlier run's (a reload mid-export, an old download). */
async function clearDirectory(dir: FileSystemDirectoryHandle): Promise<void> {
	const names: string[] = [];
	for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
		names.push(name);
	}
	for (const name of names) await dir.removeEntry(name).catch(() => undefined);
}

/** Answers one request at a time; the caller awaits each reply before it sends the next. */
export function createArchiveSession(): (request: ArchiveRequest) => Promise<ArchiveReply> {
	let zip: ZipWriter | null = null;
	let output: ByteOutput | null = null;

	const reply = (file?: Blob): ArchiveReply => ({
		bytes: zip?.bytesWritten ?? 0,
		pieces: output?.drain() ?? [],
		file,
	});

	return async (request) => {
		switch (request.type) {
			case "open": {
				await output?.abort();
				output =
					request.format === "base64"
						? base64Output()
						: ((await opfsOutput(request.fileName)) ?? memoryOutput());
				const target = output;
				zip = new ZipWriter(async (chunk) => target.write(chunk), new Date(request.modified));
				return reply();
			}
			case "add": {
				if (!zip) throw new Error("Archive is not open");
				await zip.add(request.path, entryBytes(request.payload), request.compress);
				return reply();
			}
			case "begin": {
				if (!zip) throw new Error("Archive is not open");
				await zip.begin(request.path);
				return reply();
			}
			case "append": {
				if (!zip) throw new Error("Archive is not open");
				await zip.append(request.bytes);
				return reply();
			}
			case "end": {
				if (!zip) throw new Error("Archive is not open");
				await zip.end();
				return reply();
			}
			case "finish": {
				if (!zip || !output) throw new Error("Archive is not open");
				await zip.finish();
				const file = await output.close();
				const done = reply(file);
				zip = null;
				output = null;
				return done;
			}
			case "abort": {
				await output?.abort();
				zip = null;
				output = null;
				return { bytes: 0, pieces: [] };
			}
		}
	};
}
