// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PartHashRequest } from "../part-hash.worker";

vi.mock("../../../utils/log", () => ({ log: { warn: () => {}, error: () => {} } }));

const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Answers in a later task, as a real worker does; `fail` stands for a worker that died. */
const fake = vi.hoisted(() => ({
	posted: [] as { transfer: Transferable[]; ack?: boolean }[],
	fail: false,
	hang: false,
	terminated: 0,
}));
vi.mock("../part-hash.worker?worker", async () => {
	const { createHashResponder } = await import("../part-hash.worker");
	class FakeWorker {
		onmessage: ((event: { data: unknown }) => void) | null = null;
		onerror: ((event: { error?: unknown; message?: string }) => void) | null = null;
		private respond = createHashResponder();
		postMessage(message: PartHashRequest, transfer: Transferable[]) {
			fake.posted.push({ transfer, ack: message.ack });
			const response = this.respond(structuredClone(message, { transfer }));
			if (fake.hang) return;
			setTimeout(() => {
				if (fake.fail) this.onerror?.({ message: "worker died" });
				else if (response) this.onmessage?.({ data: response });
			}, 0);
		}
		terminate() {
			fake.terminated++;
		}
	}
	return { default: FakeWorker };
});

const { inThreadHasher, openPartHasher, openStreamHasher, WORKER_TIMEOUT_MS } = await import(
	"../part-hash"
);

afterEach(() => {
	vi.unstubAllGlobals();
	fake.posted.length = 0;
	fake.fail = false;
	fake.hang = false;
	fake.terminated = 0;
	vi.useRealTimers();
});

const bytes = () => new Uint8Array(700 * 1024).map((_, i) => i % 253);

describe("part hashing", () => {
	it("hashes on the main thread in blocks, yielding between them", async () => {
		const input = bytes();
		const realSetTimeout = globalThis.setTimeout;
		let yields = 0;
		vi.stubGlobal("setTimeout", (run: () => void, ms?: number) => {
			yields++;
			return realSetTimeout(run, ms);
		});
		expect(await inThreadHasher().hash(input)).toBe(hex(input));
		expect(yields).toBe(3);
	});

	it("falls back to the main thread where there is no Worker", async () => {
		const input = bytes();
		const hasher = await openPartHasher();
		expect(await hasher.hash(input)).toBe(hex(input));
		expect(fake.posted).toHaveLength(0);
	});

	it("hashes in the worker, handing the bytes over", async () => {
		vi.stubGlobal("Worker", class {});
		const input = bytes();
		const expected = hex(input);
		const hasher = await openPartHasher();
		expect(await hasher.hash(input)).toBe(expected);
		expect(fake.posted[0].transfer).toHaveLength(1);
		hasher.close();
		expect(fake.terminated).toBe(1);
	});

	it("gives up on a worker that never answers", async () => {
		vi.stubGlobal("Worker", class {});
		const hasher = await openPartHasher();
		const stream = await openStreamHasher();
		vi.useFakeTimers();
		fake.hang = true;
		const part = hasher.hash(bytes());
		const digest = stream.digest();
		const settled = Promise.allSettled([part, digest]);
		await vi.advanceTimersByTimeAsync(WORKER_TIMEOUT_MS);
		const [a, b] = await settled;
		expect(a).toMatchObject({ status: "rejected", reason: new Error("Hash worker timed out") });
		expect(b).toMatchObject({ status: "rejected", reason: new Error("Hash worker timed out") });
	});

	it("rejects the pending and every later hash once the worker fails", async () => {
		vi.stubGlobal("Worker", class {});
		fake.fail = true;
		const hasher = await openPartHasher();
		await expect(hasher.hash(bytes())).rejects.toThrow("worker died");
		await expect(hasher.hash(bytes())).rejects.toThrow("worker died");
	});
});

describe("stream hashing", () => {
	const pieces = (input: Uint8Array) => [
		input.slice(0, 1000),
		input.slice(1000, 300_000),
		input.slice(300_000),
	];

	it("hashes a whole file fed in pieces, in the worker", async () => {
		vi.stubGlobal("Worker", class {});
		const input = bytes();
		const hasher = await openStreamHasher();
		for (const piece of pieces(input)) await hasher.update(piece);
		expect(await hasher.digest()).toBe(hex(input));
		expect(fake.posted).toHaveLength(4);
		hasher.close();
		expect(fake.terminated).toBe(1);
	});

	it("hashes a whole file fed in pieces on the main thread where there is no Worker", async () => {
		const input = bytes();
		const hasher = await openStreamHasher();
		for (const piece of pieces(input)) await hasher.update(piece);
		expect(await hasher.digest()).toBe(hex(input));
		expect(fake.posted).toHaveLength(0);
	});

	it("waits for the worker every few MB, so a slow hash holds the download back", async () => {
		vi.stubGlobal("Worker", class {});
		const hasher = await openStreamHasher();
		const piece = () => new Uint8Array(3 * 1024 * 1024);
		for (let i = 0; i < 3; i++) await hasher.update(piece());
		expect(fake.posted.map((post) => post.ack)).toEqual([false, false, true]);
		hasher.close();
	});

	it("rejects the digest once the worker fails", async () => {
		vi.stubGlobal("Worker", class {});
		fake.fail = true;
		const hasher = await openStreamHasher();
		await hasher.update(bytes());
		await expect(hasher.digest()).rejects.toThrow("worker died");
	});
});
