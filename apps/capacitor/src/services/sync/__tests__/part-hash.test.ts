// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/log", () => ({ log: { warn: () => {}, error: () => {} } }));

const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Answers in a later task, as a real worker does; `fail` stands for a worker that died. */
const fake = vi.hoisted(() => ({
	posted: [] as { transfer: Transferable[] }[],
	fail: false,
	terminated: 0,
}));
vi.mock("../part-hash.worker?worker", async () => {
	const { createHash: hash } = await import("node:crypto");
	class FakeWorker {
		onmessage: ((event: { data: unknown }) => void) | null = null;
		onerror: ((event: { error?: unknown; message?: string }) => void) | null = null;
		postMessage(message: { id: number; bytes: ArrayBuffer }, transfer: Transferable[]) {
			fake.posted.push({ transfer });
			const hexOf = hash("sha256").update(new Uint8Array(message.bytes)).digest("hex");
			setTimeout(() => {
				if (fake.fail) this.onerror?.({ message: "worker died" });
				else this.onmessage?.({ data: { id: message.id, hex: hexOf } });
			}, 0);
		}
		terminate() {
			fake.terminated++;
		}
	}
	return { default: FakeWorker };
});

const { inThreadHasher, openPartHasher } = await import("../part-hash");

afterEach(() => {
	vi.unstubAllGlobals();
	fake.posted.length = 0;
	fake.fail = false;
	fake.terminated = 0;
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

	it("rejects the pending and every later hash once the worker fails", async () => {
		vi.stubGlobal("Worker", class {});
		fake.fail = true;
		const hasher = await openPartHasher();
		await expect(hasher.hash(bytes())).rejects.toThrow("worker died");
		await expect(hasher.hash(bytes())).rejects.toThrow("worker died");
	});
});
