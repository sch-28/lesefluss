// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cachedSource } from "../block-cache";
import type { ByteSource } from "../paths";

const BLOCK = 16;

/** A file in memory that records every read and can hold reads open. */
function memorySource(size: number, { hold = false } = {}) {
	const bytes = Uint8Array.from({ length: size }, (_, i) => i % 251);
	const reads: { offset: number; length: number; signal?: AbortSignal }[] = [];
	const waiting: (() => void)[] = [];
	let inFlight = 0;
	let peak = 0;
	let failNext = false;
	const source: ByteSource = {
		size,
		async read(offset, length, signal) {
			reads.push({ offset, length, signal });
			inFlight++;
			peak = Math.max(peak, inFlight);
			try {
				if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
				if (failNext) {
					failNext = false;
					throw new Error("FILE_READ_FAILED");
				}
				return bytes.slice(offset, offset + length);
			} finally {
				inFlight--;
			}
		},
	};
	return {
		source,
		bytes,
		reads,
		peak: () => peak,
		failNext: () => {
			failNext = true;
		},
		releaseAll: () => {
			for (const resolve of waiting.splice(0)) resolve();
		},
	};
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a file read through the block cache", () => {
	it("returns exactly the bytes asked for, across block boundaries", async () => {
		const file = memorySource(200);
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 8 });
		for (const [offset, length] of [
			[0, 1],
			[15, 2],
			[3, 40],
			[190, 10],
			[0, 64],
			[199, 1],
		]) {
			expect(await cached.read(offset, length)).toEqual(file.bytes.slice(offset, offset + length));
		}
		expect(cached.size).toBe(200);
	});

	it("reads only the blocks a request touches, and each block once", async () => {
		const file = memorySource(10_000);
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 8 });
		await Promise.all([cached.read(9_990, 10), cached.read(9_995, 5)]);
		expect(file.reads.map((r) => r.offset)).toEqual([9_984]);
		expect(file.reads[0].length).toBe(16);
	});

	it("keeps at most its block budget, and reads an evicted block again", async () => {
		const file = memorySource(1_000);
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 2 });
		await cached.read(0, 1);
		await cached.read(16, 1);
		await cached.read(32, 1);
		await cached.read(16, 1);
		expect(file.reads).toHaveLength(3);
		await cached.read(0, 1);
		expect(file.reads).toHaveLength(4);
	});

	it("never has more than six reads at once, however many pages ask", async () => {
		const file = memorySource(10_000, { hold: true });
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 100 });
		const all = Promise.all(Array.from({ length: 40 }, (_, i) => cached.read(i * BLOCK, 1)));
		for (let i = 0; i < 10; i++) {
			await flush();
			file.releaseAll();
		}
		await all;
		expect(file.peak()).toBe(6);
		expect(file.reads).toHaveLength(40);
	});

	it("counts a read too large for the cache against the same limit", async () => {
		const file = memorySource(10_000, { hold: true });
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 4, maxInFlight: 2 });
		const all = Promise.all([cached.read(0, 100), cached.read(200, 100), cached.read(400, 100)]);
		await flush();
		expect(file.reads).toHaveLength(2);
		for (let i = 0; i < 5; i++) {
			file.releaseAll();
			await flush();
		}
		const parts = await all;
		expect(parts[2]).toEqual(file.bytes.slice(400, 500));
	});

	it("does not keep a failed read: the next request asks the file again", async () => {
		const file = memorySource(100);
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 4 });
		file.failNext();
		await expect(cached.read(0, 4)).rejects.toThrow("FILE_READ_FAILED");
		expect(await cached.read(0, 4)).toEqual(file.bytes.slice(0, 4));
		expect(file.reads).toHaveLength(2);
	});

	it("refuses a range outside the file instead of handing back short bytes", async () => {
		const cached = cachedSource(memorySource(100).source, { blockBytes: BLOCK });
		await expect(cached.read(90, 20)).rejects.toThrow("FILE_READ_FAILED");
		await expect(cached.read(-1, 2)).rejects.toThrow("FILE_READ_FAILED");
	});

	it("stops a block's read once every request waiting on it gave up", async () => {
		const file = memorySource(100, { hold: true });
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 4 });
		const first = new AbortController();
		const second = new AbortController();
		const a = cached.read(0, 4, first.signal);
		const b = cached.read(2, 4, second.signal);
		await flush();
		first.abort();
		expect(file.reads[0].signal?.aborted).toBe(false);
		second.abort();
		expect(file.reads[0].signal?.aborted).toBe(true);
		await expect(a).rejects.toMatchObject({ name: "AbortError" });
		await expect(b).rejects.toMatchObject({ name: "AbortError" });
		file.releaseAll();
	});

	it("fetches the blocks after a read ahead, within half its budget, and never past the end", async () => {
		const file = memorySource(100);
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 4, readAhead: 5 });
		await cached.read(0, 4);
		await flush();
		expect(file.reads.map((r) => r.offset)).toEqual([0, 16, 32]);
		await cached.read(80, 4);
		await flush();
		expect(file.reads.map((r) => r.offset).slice(3)).toEqual([80, 96]);
	});

	it("drops a failed read ahead without failing the read that asked", async () => {
		const file = memorySource(100, { hold: true });
		const cached = cachedSource(file.source, { blockBytes: BLOCK, maxBlocks: 8, readAhead: 1 });
		const asked = cached.read(0, 4);
		await flush();
		file.releaseAll();
		await expect(asked).resolves.toHaveLength(4);
		await flush();
		file.failNext();
		file.releaseAll();
		await flush();
		file.releaseAll();
		await expect(cached.read(16, 4)).resolves.toEqual(file.bytes.slice(16, 20));
		file.releaseAll();
	});
});
