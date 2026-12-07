import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/app", () => ({ App: { getInfo: async () => ({ version: "3.1.0" }) } }));
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "android" } }));
vi.mock("../../sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));

let fetchMock = vi.fn();

beforeEach(() => {
	localStorage.setItem("lesefluss:telemetry-enabled", "true");
	vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/150.0.1.2" });
	fetchMock = vi.fn().mockResolvedValue({ ok: true });
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.doUnmock("../index");
	// The module throttles each event type and caps the batches per launch: each test needs a fresh copy.
	vi.resetModules();
});

const settle = () => new Promise((resolve) => setTimeout(resolve));
const bodies = () =>
	fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));

describe("the position rule's counters (LESE-315)", () => {
	it("ac-1, ac-4: the counts so far go out as one event of counts per layout, with the app version and nothing of the book", async () => {
		const counts = await import("../position-counts");
		counts.countPosition("resize");
		counts.countPosition("resize");
		counts.countPosition("nearForeign");
		counts.setPositionLayout("pages");
		counts.countPosition("endOfBook");
		counts.countPosition("offeredSync");
		counts.countPosition("takenSync");
		counts.flushPositionCounts();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		const [body] = bodies();
		expect(body.type).toBe("reader_position_counts");
		expect(body.version).toBe("3.1.0");
		expect(body.extra).toEqual({
			scroll: { resize: 2, nearForeign: 1 },
			pages: { endOfBook: 1, offeredSync: 1, takenSync: 1 },
		});
		expect(Object.keys(body).sort()).toEqual(
			["at", "extra", "os", "platform", "sessionId", "type", "version", "webview"].sort(),
		);
	});

	it("sends nothing without counts, and each count once: a flush starts the next batch empty", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const counts = await import("../position-counts");
		counts.setPositionLayout("page-book");
		counts.flushPositionCounts();
		counts.countPosition("staleSave");
		counts.flushPositionCounts();
		counts.flushPositionCounts();
		vi.setSystemTime(Date.now() + 31_000);
		counts.countPosition("reopenOff");
		counts.flushPositionCounts();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(bodies().map((body) => body.extra)).toEqual([
			{ "page-book": { staleSave: 1 } },
			{ "page-book": { reopenOff: 1 } },
		]);
	});

	it("keeps the counts for the next flush while the throttle holds a batch back", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const counts = await import("../position-counts");
		counts.countPosition("voice");
		counts.flushPositionCounts();
		counts.countPosition("relayout");
		counts.flushPositionCounts();
		vi.setSystemTime(Date.now() + 31_000);
		counts.countPosition("relayout");
		counts.flushPositionCounts();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(bodies()[1].extra).toEqual({ scroll: { relayout: 2 } });
	});

	it("caps the batches of one launch", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const counts = await import("../position-counts");
		for (let i = 0; i < 12; i++) {
			vi.setSystemTime(Date.now() + 31_000);
			counts.countPosition("foreignFar");
			counts.flushPositionCounts();
		}
		await settle();
		expect(fetchMock).toHaveBeenCalledTimes(10);
	});

	it("counts a save the database refused as older, and nothing for one it wrote or that failed", async () => {
		const counts = await import("../position-counts");
		const stale = { outcome: Promise.resolve({ kind: "stale" }) };
		expect(counts.countStaleSave(stale)).toBe(stale);
		counts.countStaleSave({ outcome: Promise.resolve({ kind: "written" }) });
		counts.countStaleSave({ outcome: Promise.reject(new Error("db closed")) });
		await settle();
		counts.flushPositionCounts();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(bodies()[0].extra).toEqual({ scroll: { staleSave: 1 } });
	});

	it("ac-3: with diagnostics off nothing is sent, and the counts of that time never go out once they are on", async () => {
		localStorage.setItem("lesefluss:telemetry-enabled", "false");
		const counts = await import("../position-counts");
		const { setTelemetryEnabled } = await import("../index");
		counts.countPosition("resize");
		counts.flushPositionCounts();
		setTelemetryEnabled(true);
		counts.flushPositionCounts();
		await settle();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("ac-3: a send that fails or never answers, or a reporter that throws, never reaches the caller", async () => {
		fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
		const counts = await import("../position-counts");
		counts.countPosition("resize");
		expect(() => counts.flushPositionCounts()).not.toThrow();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

		vi.useFakeTimers({ toFake: ["Date"] });
		fetchMock.mockReturnValue(new Promise(() => {}));
		vi.setSystemTime(Date.now() + 31_000);
		counts.countPosition("resize");
		expect(counts.flushPositionCounts()).toBeUndefined();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

		vi.resetModules();
		vi.doMock("../index", () => ({
			isTelemetryEnabled: () => true,
			reportEvent: () => {
				throw new Error("reporter broke");
			},
		}));
		const broken = await import("../position-counts");
		expect(() => {
			broken.countPosition("resize");
			broken.flushPositionCounts();
			broken.countStaleSave({ outcome: Promise.resolve({ kind: "stale" }) });
			broken.countStaleSave({} as never);
		}).not.toThrow();
	});
});
