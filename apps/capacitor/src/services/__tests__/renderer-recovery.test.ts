import { beforeEach, describe, expect, it, vi } from "vitest";

const reportEvent = vi.fn();
const take = vi.fn();
let platform = "android";

vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => platform },
	registerPlugin: () => ({ take: () => take() }),
}));
vi.mock("../telemetry", () => ({ reportEvent: (...args: unknown[]) => reportEvent(...args) }));

async function load() {
	vi.resetModules();
	return import("../renderer-recovery");
}

describe("renderer recovery", () => {
	beforeEach(() => {
		reportEvent.mockReset();
		take.mockReset();
		platform = "android";
	});

	it("hands over the book and reports only the reason", async () => {
		take.mockResolvedValue({ reason: "killed", bookId: "book-7" });
		const { takeRendererRestart, RENDERER_RESTART_EVENT } = await load();
		expect(await takeRendererRestart()).toEqual({ reason: "killed", bookId: "book-7" });
		await Promise.resolve();
		expect(reportEvent).toHaveBeenCalledTimes(1);
		expect(reportEvent).toHaveBeenCalledWith(RENDERER_RESTART_EVENT, {
			extra: { reason: "killed" },
		});
	});

	it("reads the native flag once per launch", async () => {
		take.mockResolvedValue({ reason: "crashed" });
		const { takeRendererRestart } = await load();
		await takeRendererRestart();
		expect(await takeRendererRestart()).toEqual({ reason: "crashed", bookId: null });
		expect(take).toHaveBeenCalledTimes(1);
	});

	it("is quiet on an ordinary launch, off Android and on a shell without the plugin", async () => {
		take.mockResolvedValue({});
		expect(await (await load()).takeRendererRestart()).toBeNull();
		take.mockRejectedValue(new Error("not implemented"));
		expect(await (await load()).takeRendererRestart()).toBeNull();
		platform = "web";
		expect(await (await load()).takeRendererRestart()).toBeNull();
		await Promise.resolve();
		expect(reportEvent).not.toHaveBeenCalled();
	});

	it("drops a reason it does not know", async () => {
		const { parseRestart } = await load();
		expect(parseRestart({ reason: "oom", bookId: "b" })).toBeNull();
	});
});
