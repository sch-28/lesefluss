import { log } from "../../utils/log";
import type { ByteSource } from "../originals/paths";
import {
	type ArchiveFormat,
	type ArchiveReply,
	type ArchiveRequest,
	createArchiveSession,
	type EntryPayload,
} from "./archive";
import type { ArchiveWorkerRequest, ArchiveWorkerResponse } from "./archive.worker";
import { FILE_CHUNK_BYTES, ownBuffer } from "./limits";

export interface ArchiveChannel {
	request(request: ArchiveRequest, transfer?: Transferable[]): Promise<ArchiveReply>;
	close(): void;
}

export function inThreadChannel(): ArchiveChannel {
	const handle = createArchiveSession();
	return { request: (request) => handle(request), close: () => {} };
}

async function workerChannel(): Promise<ArchiveChannel> {
	const { default: ArchiveWorker } = await import("./archive.worker?worker");
	const worker: Worker = new ArchiveWorker();
	const pending = new Map<
		number,
		{ resolve: (reply: ArchiveReply) => void; reject: (reason: unknown) => void }
	>();
	let nextId = 0;
	// Once failed, the worker answers nothing more; later requests must reject rather than hang.
	let failure: unknown = null;
	const failAll = (reason: unknown) => {
		failure ??= reason;
		for (const entry of pending.values()) entry.reject(reason);
		pending.clear();
	};
	worker.onmessage = (event: MessageEvent<ArchiveWorkerResponse>) => {
		const entry = pending.get(event.data.id);
		if (!entry) return;
		pending.delete(event.data.id);
		if (event.data.reply) entry.resolve(event.data.reply);
		else entry.reject(new Error(event.data.error));
	};
	worker.onerror = (event) =>
		failAll(event.error ?? new Error(event.message || "Backup worker failed"));
	return {
		request(request, transfer = []) {
			const id = nextId++;
			return new Promise<ArchiveReply>((resolve, reject) => {
				if (failure) return reject(failure);
				pending.set(id, { resolve, reject });
				const message: ArchiveWorkerRequest = { id, request };
				worker.postMessage(message, transfer);
			});
		},
		close() {
			failAll(new Error("Backup worker closed"));
			worker.terminate();
		},
	};
}

/** A worker so the archive's byte work never stalls the UI; in-thread where workers are unavailable. */
export async function openArchiveChannel(): Promise<ArchiveChannel> {
	if (typeof Worker !== "function") return inThreadChannel();
	try {
		return await workerChannel();
	} catch (err) {
		log.warn("backup", "archive worker unavailable; zipping on the main thread:", err);
		return inThreadChannel();
	}
}

export { FILE_CHUNK_BYTES };

/** Where the finished archive goes, and how it reaches the user. */
export interface ArchiveSink {
	readonly format: ArchiveFormat;
	/** Base64 output, in order; only for the "base64" format. */
	append(pieces: string[]): Promise<void>;
	close(file: Blob | undefined): Promise<void>;
}

/** The archive as `writeBackup` sees it: entries go out one at a time, each checked against `signal` first. */
export class BackupArchive {
	private written = 0;

	constructor(
		private readonly channel: ArchiveChannel,
		private readonly sink: ArchiveSink,
		private readonly signal?: AbortSignal,
	) {}

	get bytesWritten(): number {
		return this.written;
	}

	open(fileName: string, modified: Date): Promise<void> {
		return this.send({
			type: "open",
			fileName,
			format: this.sink.format,
			modified: modified.getTime(),
		});
	}

	async add(path: string, payload: EntryPayload, compress = false): Promise<void> {
		this.signal?.throwIfAborted();
		// A transferred buffer moves to the worker instead of being copied; the caller no longer reads it.
		const transfer = payload.kind === "bytes" ? [payload.value.buffer as ArrayBuffer] : [];
		return this.send({ type: "add", path, payload, compress }, transfer);
	}

	/**
	 * `source` as one stored entry, read and sent in pieces so it never sits in
	 * memory whole; `onChunk` sees each piece before it leaves and holds the next
	 * read back until it settles. False when a read
	 * failed or came up short: the entry then ends early and holds only what was read.
	 */
	async addFile(
		path: string,
		source: ByteSource,
		onChunk?: (chunk: Uint8Array) => void | Promise<void>,
	): Promise<boolean> {
		this.signal?.throwIfAborted();
		await this.send({ type: "begin", path });
		let complete = true;
		for (let offset = 0; offset < source.size; offset += FILE_CHUNK_BYTES) {
			this.signal?.throwIfAborted();
			const length = Math.min(FILE_CHUNK_BYTES, source.size - offset);
			let chunk: Uint8Array;
			try {
				chunk = await source.read(offset, length, this.signal);
			} catch (err) {
				this.signal?.throwIfAborted();
				log.warn("backup", "reading an original for the backup failed:", err);
				complete = false;
				break;
			}
			if (chunk.byteLength !== length) {
				complete = false;
				break;
			}
			await onChunk?.(chunk);
			const owned = ownBuffer(chunk);
			await this.send({ type: "append", bytes: new Uint8Array(owned) }, [owned]);
		}
		await this.send({ type: "end" });
		return complete;
	}

	/** Resolves with the archive's size once the sink holds all of it. */
	async finish(): Promise<number> {
		this.signal?.throwIfAborted();
		const reply = await this.channel.request({ type: "finish" });
		this.written = reply.bytes;
		await this.sink.append(reply.pieces);
		await this.sink.close(reply.file);
		return reply.bytes;
	}

	async abort(): Promise<void> {
		await this.channel.request({ type: "abort" }).catch(() => undefined);
	}

	private async send(request: ArchiveRequest, transfer?: Transferable[]): Promise<void> {
		const reply = await this.channel.request(request, transfer);
		this.written = reply.bytes;
		await this.sink.append(reply.pieces);
	}
}
