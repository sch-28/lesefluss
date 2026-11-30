import type { ByteSource } from "./paths";

export const CACHE_BLOCK_BYTES = 256 * 1024;
export const CACHE_BLOCKS = 24;
/** The page pipeline's limit: more reads at once only queue in the local server. */
export const MAX_READS_IN_FLIGHT = 6;

type Block = {
	bytes: Promise<Uint8Array>;
	controller: AbortController;
	waiters: number;
	settled: boolean;
};

const abortError = () => new DOMException("Aborted", "AbortError");

/** At most `limit` tasks run at once; a queued task whose signal aborted never starts. */
function createLimiter(limit: number) {
	let running = 0;
	const queue: (() => void)[] = [];
	const next = () => {
		if (running >= limit) return;
		queue.shift()?.();
	};
	return <T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			queue.push(() => {
				if (signal.aborted) {
					reject(abortError());
					next();
					return;
				}
				running++;
				task()
					.then(resolve, reject)
					.finally(() => {
						running--;
						next();
					});
			});
			next();
		});
}

/**
 * `source` read in aligned blocks, the last `maxBlocks` kept, at most
 * `maxInFlight` reads at once. A read larger than half the cache goes to the
 * source directly, so one big request never evicts every page's blocks.
 * `readAhead` blocks after each read are fetched before they are asked for.
 */
export function cachedSource(
	source: ByteSource,
	{
		blockBytes = CACHE_BLOCK_BYTES,
		maxBlocks = CACHE_BLOCKS,
		maxInFlight = MAX_READS_IN_FLIGHT,
		readAhead = 0,
	} = {},
): ByteSource {
	const blocks = new Map<number, Block>();
	const limit = createLimiter(maxInFlight);

	const touch = (index: number, block: Block) => {
		blocks.delete(index);
		blocks.set(index, block);
		for (const [oldest, old] of blocks) {
			if (blocks.size <= maxBlocks) break;
			if (!old.settled) continue;
			blocks.delete(oldest);
		}
	};

	const blockAt = (index: number): Block => {
		const cached = blocks.get(index);
		if (cached) {
			touch(index, cached);
			return cached;
		}
		const controller = new AbortController();
		const offset = index * blockBytes;
		const length = Math.min(blockBytes, source.size - offset);
		const block: Block = {
			controller,
			waiters: 0,
			settled: false,
			bytes: limit(() => source.read(offset, length, controller.signal), controller.signal),
		};
		block.bytes.then(
			() => {
				block.settled = true;
			},
			() => {
				// A failed read is never served from the cache.
				if (blocks.get(index) === block) blocks.delete(index);
			},
		);
		touch(index, block);
		return block;
	};

	const lastBlock = Math.max(0, Math.ceil(source.size / blockBytes) - 1);
	// Never more ahead than half the cache, so what was asked for is not evicted by what was guessed.
	const ahead = Math.min(readAhead, Math.floor(maxBlocks / 2));
	const prefetchAfter = (index: number) => {
		for (let next = index + 1; next <= Math.min(lastBlock, index + ahead); next++) {
			if (blocks.has(next)) continue;
			// Unwatched: a failed guess is dropped from the cache and read again when asked for.
			blockAt(next).bytes.catch(() => {});
		}
	};

	const waitFor = (index: number, block: Block, signal?: AbortSignal): Promise<Uint8Array> => {
		if (!signal) return block.bytes;
		if (signal.aborted) return Promise.reject(abortError());
		block.waiters++;
		return new Promise<Uint8Array>((resolve, reject) => {
			const onAbort = () => {
				block.waiters--;
				if (block.waiters === 0 && !block.settled) {
					block.controller.abort();
					if (blocks.get(index) === block) blocks.delete(index);
				}
				reject(abortError());
			};
			signal.addEventListener("abort", onAbort, { once: true });
			block.bytes.then(
				(bytes) => {
					signal.removeEventListener("abort", onAbort);
					block.waiters--;
					resolve(bytes);
				},
				(err) => {
					signal.removeEventListener("abort", onAbort);
					block.waiters--;
					reject(err);
				},
			);
		});
	};

	return {
		size: source.size,
		async read(offset, length, signal) {
			if (offset < 0 || length < 0 || offset + length > source.size) {
				throw new Error("FILE_READ_FAILED");
			}
			if (length === 0) return new Uint8Array(0);
			if (length > (maxBlocks * blockBytes) / 2) {
				return limit(
					() => source.read(offset, length, signal),
					signal ?? new AbortController().signal,
				);
			}
			const first = Math.floor(offset / blockBytes);
			const last = Math.floor((offset + length - 1) / blockBytes);
			const asked = Array.from({ length: last - first + 1 }, (_, i) =>
				waitFor(first + i, blockAt(first + i), signal),
			);
			if (ahead > 0) prefetchAfter(last);
			const parts = await Promise.all(asked);
			const out = new Uint8Array(length);
			for (const [i, bytes] of parts.entries()) {
				const blockStart = (first + i) * blockBytes;
				const from = Math.max(offset, blockStart) - blockStart;
				const to = Math.min(offset + length, blockStart + bytes.byteLength) - blockStart;
				out.set(bytes.subarray(from, to), blockStart + from - offset);
			}
			return out;
		},
	};
}
