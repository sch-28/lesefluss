import { log } from "../../utils/log";
import { ownBuffer } from "../backup/limits";
import { createSha256 } from "../originals/paths";
import type { PartHashRequest, PartHashResponse } from "./part-hash.worker";

/** SHA-256 of one part off the UI thread. `hash` may take the bytes over: the caller must not read them after. */
export interface PartHasher {
	hash(bytes: Uint8Array): Promise<string>;
	close(): void;
}

const BLOCK_BYTES = 256 * 1024;
const STREAM_WINDOW_BYTES = 8 * 1024 * 1024;
/** A part takes well under a second; a worker silent this long has hung. */
export const WORKER_TIMEOUT_MS = 60_000;
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function inThreadHasher(): PartHasher {
	return {
		async hash(bytes) {
			const hasher = inThreadStreamHasher();
			await hasher.update(bytes);
			return hasher.digest();
		},
		close() {},
	};
}

/** One file's SHA-256 fed in order. `update` may take the bytes over: the caller must not read them after. */
export interface StreamHasher {
	update(bytes: Uint8Array): Promise<void>;
	digest(): Promise<string>;
	close(): void;
}

function inThreadStreamHasher(): StreamHasher {
	const hasher = createSha256();
	return {
		async update(bytes) {
			for (let offset = 0; offset < bytes.byteLength; offset += BLOCK_BYTES) {
				hasher.update(bytes.subarray(offset, offset + BLOCK_BYTES));
				await nextTask();
			}
		},
		digest: async () => hasher.hex(),
		close() {},
	};
}

type HashWorker = {
	/** Resolves with the answer; an `update` without `ack` has none and resolves at once. */
	send(bytes: Uint8Array, stream?: PartHashRequest["stream"], ack?: boolean): Promise<string>;
	close(): void;
};

async function openHashWorker(): Promise<HashWorker> {
	const { default: PartHashWorker } = await import("./part-hash.worker?worker");
	const worker: Worker = new PartHashWorker();
	const pending = new Map<
		number,
		{ resolve: (hex: string) => void; reject: (e: unknown) => void }
	>();
	let nextId = 0;
	let failure: unknown = null;
	const failAll = (reason: unknown) => {
		failure ??= reason;
		for (const entry of pending.values()) entry.reject(reason);
		pending.clear();
	};
	worker.onmessage = (event: MessageEvent<PartHashResponse>) => {
		const entry = pending.get(event.data.id);
		pending.delete(event.data.id);
		entry?.resolve(event.data.hex);
	};
	worker.onerror = (event) =>
		failAll(event.error ?? new Error(event.message || "Hash worker failed"));
	return {
		send(bytes, stream, ack = false) {
			if (failure) return Promise.reject(failure);
			const id = nextId++;
			const buffer = ownBuffer(bytes);
			const message: PartHashRequest = stream
				? { id, bytes: buffer, stream, ack }
				: { id, bytes: buffer };
			if (stream === "update" && !ack) {
				worker.postMessage(message, [buffer]);
				return Promise.resolve("");
			}
			return new Promise<string>((resolve, reject) => {
				const timer = setTimeout(
					() => failAll(new Error("Hash worker timed out")),
					WORKER_TIMEOUT_MS,
				);
				const settle =
					<T>(done: (value: T) => void) =>
					(value: T) => {
						clearTimeout(timer);
						done(value);
					};
				pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
				worker.postMessage(message, [buffer]);
			});
		},
		close() {
			failAll(new Error("Hash worker closed"));
			worker.terminate();
		},
	};
}

async function workerHasher(): Promise<PartHasher> {
	const worker = await openHashWorker();
	return { hash: (bytes) => worker.send(bytes), close: worker.close };
}

/** A file hashed off the UI thread as it arrives; on the main thread where there is no worker. */
export async function openStreamHasher(): Promise<StreamHasher> {
	if (typeof Worker !== "function") return inThreadStreamHasher();
	try {
		const worker = await openHashWorker();
		let unacked = 0;
		return {
			// Waits for the worker every few MB, so a slow hash holds the download back instead of queueing the file in memory.
			async update(bytes) {
				unacked += bytes.byteLength;
				const ack = unacked >= STREAM_WINDOW_BYTES;
				if (ack) unacked = 0;
				await worker.send(bytes, "update", ack);
			},
			digest: () => worker.send(new Uint8Array(0), "digest"),
			close: worker.close,
		};
	} catch (err) {
		log.warn("sync", "hash worker unavailable; hashing on the main thread:", err);
		return inThreadStreamHasher();
	}
}

export async function openPartHasher(): Promise<PartHasher> {
	if (typeof Worker !== "function") return inThreadHasher();
	try {
		return await workerHasher();
	} catch (err) {
		log.warn("sync", "hash worker unavailable; hashing on the main thread:", err);
		return inThreadHasher();
	}
}
