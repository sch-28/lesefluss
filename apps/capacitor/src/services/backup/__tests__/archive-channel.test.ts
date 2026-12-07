// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

class DyingWorker {
	onmessage: ((event: MessageEvent) => void) | null = null;
	onerror: ((event: { error?: unknown; message?: string }) => void) | null = null;
	terminated = false;
	postMessage() {
		queueMicrotask(() => this.onerror?.({ message: "script failed to load" }));
	}
	terminate() {
		this.terminated = true;
	}
}

vi.mock("../archive.worker?worker", () => ({ default: DyingWorker }));

afterEach(() => vi.unstubAllGlobals());

describe("archive worker channel", () => {
	it("rejects every request after the worker failed, so an abort cannot hang the job", async () => {
		vi.stubGlobal("Worker", DyingWorker);
		const { openArchiveChannel } = await import("../archive-client");
		const channel = await openArchiveChannel();

		await expect(
			channel.request({ type: "open", fileName: "b.zip", format: "file", modified: 0 }),
		).rejects.toThrow("script failed to load");
		await expect(channel.request({ type: "abort" })).rejects.toThrow("script failed to load");
		channel.close();
	});
});
