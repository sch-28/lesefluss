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
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function inThreadHasher(): PartHasher {
	return {
		async hash(bytes) {
			const hasher = createSha256();
			for (let offset = 0; offset < bytes.byteLength; offset += BLOCK_BYTES) {
				hasher.update(bytes.subarray(offset, offset + BLOCK_BYTES));
				await nextTask();
			}
			return hasher.hex();
		},
		close() {},
	};
}

async function workerHasher(): Promise<PartHasher> {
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
		hash(bytes) {
			const id = nextId++;
			return new Promise<string>((resolve, reject) => {
				if (failure) return reject(failure);
				pending.set(id, { resolve, reject });
				const buffer = ownBuffer(bytes);
				const message: PartHashRequest = { id, bytes: buffer };
				worker.postMessage(message, [buffer]);
			});
		},
		close() {
			failAll(new Error("Hash worker closed"));
			worker.terminate();
		},
	};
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
