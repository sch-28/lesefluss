import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Posted = { id: number; blob: Blob; options?: ImageBitmapOptions; crop?: unknown };

class FakeWorker {
	static made: FakeWorker[] = [];
	posted: Posted[] = [];
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onerror: ((event: { error?: unknown; message: string }) => void) | null = null;
	terminated = false;
	constructor() {
		FakeWorker.made.push(this);
	}
	postMessage(message: Posted) {
		this.posted.push(message);
	}
	terminate() {
		this.terminated = true;
	}
	reply(data: unknown) {
		this.onmessage?.({ data });
	}
}

vi.mock("../decode-bitmap.worker?worker", () => ({ default: FakeWorker }));
vi.mock("../../../utils/log", () => ({ log: { warn: vi.fn() } }));

const onMain = vi.fn();
const settle = () => new Promise((resolve) => setTimeout(resolve));
const bitmap = () => ({ width: 1, height: 1, close: vi.fn() });

beforeEach(() => {
	vi.resetModules();
	FakeWorker.made = [];
	onMain.mockImplementation(async () => bitmap());
	vi.stubGlobal("Worker", function Worker() {});
	vi.stubGlobal("createImageBitmap", onMain);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

const blob = new Blob([new Uint8Array(4)], { type: "image/png" });
const resize = { resizeWidth: 10, resizeHeight: 20, resizeQuality: "high" } as const;

describe("decoding a page's bitmap (LESE-344)", () => {
	it("decodes and resizes in one worker, not on the main thread, each answer to its own ask", async () => {
		const { decodeBitmap } = await import("../decode-bitmap");
		const first = decodeBitmap(blob, resize);
		const second = decodeBitmap(blob);
		await settle();
		expect(FakeWorker.made).toHaveLength(1);
		const [worker] = FakeWorker.made;
		expect(worker.posted.map((ask) => ask.options)).toEqual([resize, undefined]);
		const late = bitmap();
		const soon = bitmap();
		worker.reply({ id: worker.posted[1].id, bitmap: soon });
		worker.reply({ id: worker.posted[0].id, bitmap: late });
		await expect(first).resolves.toBe(late);
		await expect(second).resolves.toBe(soon);
		expect(onMain).not.toHaveBeenCalled();
	});

	it("passes a decode error on as the draw's failure", async () => {
		const { decodeBitmap } = await import("../decode-bitmap");
		const draw = decodeBitmap(blob);
		await settle();
		const [worker] = FakeWorker.made;
		worker.reply({ id: worker.posted[0].id, error: "The source image could not be decoded." });
		await expect(draw).rejects.toThrow("could not be decoded");
	});

	it("decodes on the main thread when the worker breaks, the asks it held included", async () => {
		const { decodeBitmap } = await import("../decode-bitmap");
		const held = decodeBitmap(blob, resize);
		await settle();
		const [worker] = FakeWorker.made;
		worker.onerror?.({ message: "boom" });
		await expect(held).resolves.toMatchObject({ width: 1 });
		expect(worker.terminated).toBe(true);
		await decodeBitmap(blob);
		expect(FakeWorker.made, "no second worker").toHaveLength(1);
		expect(onMain.mock.calls.map((call) => call[1])).toEqual([resize, undefined]);
	});

	it("decodes on the main thread where there are no workers", async () => {
		vi.stubGlobal("Worker", undefined);
		const { decodeBitmap } = await import("../decode-bitmap");
		await decodeBitmap(blob, resize);
		expect(onMain).toHaveBeenCalledWith(blob, resize);
	});

	it("hands a crop to the worker, and crops on the main thread too (LESE-347)", async () => {
		const crop = { x: 10, y: 20, width: 30, height: 40 };
		const { decodeBitmap } = await import("../decode-bitmap");
		const asked = decodeBitmap(blob, resize, crop);
		await settle();
		const [worker] = FakeWorker.made;
		expect(worker.posted[0].crop).toEqual(crop);
		worker.reply({ id: worker.posted[0].id, bitmap: bitmap() });
		await asked;
		vi.resetModules();
		vi.stubGlobal("Worker", undefined);
		const { decodeBitmap: here } = await import("../decode-bitmap");
		await here(blob, resize, crop);
		expect(onMain).toHaveBeenCalledWith(blob, 10, 20, 30, 40, resize);
	});
});
