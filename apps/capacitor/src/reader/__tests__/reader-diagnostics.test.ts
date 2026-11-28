import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReaderLayout } from "../layouts/layout";
import type { ReaderSession } from "../shell/reader-session";

vi.mock("@capacitor/app", () => ({ App: { getInfo: async () => ({ version: "3.0.0" }) } }));
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "android" } }));
vi.mock("../../services/sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));

let frames: FrameRequestCallback[] = [];
let longTasks: ((list: { getEntries(): { duration: number }[] }) => void) | null = null;
let fetchMock = vi.fn();

class FakeObserver {
	static supportedEntryTypes = ["longtask"];
	constructor(callback: NonNullable<typeof longTasks>) {
		longTasks = callback;
	}
	observe() {}
	disconnect() {
		longTasks = null;
	}
}

beforeEach(() => {
	localStorage.setItem("lesefluss:telemetry-enabled", "true");
	fetchMock = vi.fn().mockResolvedValue({ ok: true });
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal("PerformanceObserver", FakeObserver);
	vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
	vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(async () => {
	const { settleLeftovers } = await import("../position/__tests__/fakes");
	await settleLeftovers();
	frames = [];
	longTasks = null;
	localStorage.clear();
	vi.unstubAllGlobals();
	// The telemetry module throttles each event type per launch; each test needs a fresh copy.
	vi.resetModules();
});

const paint = () => {
	for (let i = 0; i < 2; i++) {
		const due = frames;
		frames = [];
		for (const frame of due) frame(0);
	}
};

const sent = () =>
	fetchMock.mock.calls.map(([, init]) => {
		const { type, extra } = JSON.parse((init as RequestInit).body as string);
		return { type, extra };
	});
const settle = () => new Promise((resolve) => setTimeout(resolve));

function fakeSession(kept: number, { markupRejected = false, browsing = false } = {}) {
	return {
		renderer: {
			model: {
				text: "x".repeat(5000),
				sections: [{}, {}, {}],
				wordChars: new Int32Array(1000),
				markupRejected,
			},
		},
		controller: {
			kept: () => ({ word: kept, offsetPx: 0 }),
			browseAnchor: () => (browsing ? { word: kept, offsetPx: 0 } : null),
		},
	} as unknown as ReaderSession;
}

const layoutShowing = (start: number, end: number) =>
	({ visibleWords: () => ({ start, end }) }) as unknown as ReaderLayout;

async function watch(
	session: ReaderSession,
	layout: ReaderLayout,
	clock = { t: 1000 },
	mode: "scroll" | "page" = "scroll",
) {
	const { watchReaderView } = await import("../shell/reader-diagnostics");
	const host = document.createElement("div");
	const stop = watchReaderView(host, layout, session, mode, () => clock.t);
	return { host, stop, clock };
}

describe("the new reader's diagnostics (LESE-92.17)", () => {
	it("reports a restore that landed off screen, with by how many words, and the open time (ac-1)", async () => {
		const { clock } = await watch(fakeSession(150), layoutShowing(200, 260));
		clock.t += 42;
		paint();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(sent()).toEqual([
			{ type: "reader_section_open", extra: { ms: 42, words: 60 } },
			{ type: "reader_restore_off", extra: { off: 50, mode: "scroll" } },
		]);
	});

	it("LESE-315 ac-2: a restore off screen is also counted, under the layout it shows in", async () => {
		await watch(fakeSession(150), layoutShowing(200, 260), { t: 1000 }, "page");
		paint();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		const { flushPositionCounts } = await import("../../services/telemetry/position-counts");
		flushPositionCounts();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		expect(sent().at(-1)).toEqual({
			type: "reader_position_counts",
			extra: { pages: { reopenOff: 1 } },
		});
	});

	it("reports no restore event when the kept word is on screen or the reader browses", async () => {
		await watch(fakeSession(230), layoutShowing(200, 260));
		await watch(fakeSession(10, { browsing: true }), layoutShowing(200, 260));
		paint();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		await settle();
		expect(sent().map((e) => e.type)).toEqual(["reader_section_open"]);
	});

	it("reports a book whose markup did not fit its text once per session (ac-1)", async () => {
		const session = fakeSession(230, { markupRejected: true });
		await watch(session, layoutShowing(200, 260));
		await watch(session, layoutShowing(200, 260));
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(sent()).toEqual([
			{ type: "reader_enrichment_mismatch", extra: { textLength: 5000, sections: 3 } },
		]);
	});

	it("reports a long task while the view scrolls, and none while it rests (ac-1)", async () => {
		const { host, clock } = await watch(fakeSession(230), layoutShowing(200, 260));
		longTasks?.({ getEntries: () => [{ duration: 300 }] });
		await settle();
		expect(fetchMock).not.toHaveBeenCalled();
		host.dispatchEvent(new Event("scroll"));
		clock.t += 100;
		longTasks?.({ getEntries: () => [{ duration: 80 }, { duration: 120.4 }] });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(sent()).toEqual([{ type: "reader_long_task_scroll", extra: { ms: 120 } }]);
	});

	it("reports a save the reader closed on without writing it, with its source (ac-1)", async () => {
		const { testWriter, tick } = await import("../position/__tests__/fakes");
		const { writer, timers, handedOff } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "unmount");
		const disposed = writer.dispose();
		await tick();
		timers.fireNext();
		await disposed;
		expect(handedOff).toEqual([102]);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(sent()).toEqual([{ type: "reader_save_dropped", extra: { source: "unmount" } }]);
	});

	it("sends nothing at all while diagnostics are off (ac-2)", async () => {
		localStorage.setItem("lesefluss:telemetry-enabled", "false");
		const { host } = await watch(
			fakeSession(150, { markupRejected: true }),
			layoutShowing(200, 260),
		);
		paint();
		host.dispatchEvent(new Event("scroll"));
		longTasks?.({ getEntries: () => [{ duration: 300 }] });
		const { testWriter, tick } = await import("../position/__tests__/fakes");
		const { writer, timers } = testWriter();
		writer.save(102, "unmount");
		const disposed = writer.dispose();
		await tick();
		timers.fireNext();
		await disposed;
		await settle();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("caps an informational type at 3 sends, and a throttled report does not count", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const { reportSectionOpen } = await import("../../services/telemetry/reader-events");
			reportSectionOpen(10, 100);
			reportSectionOpen(10, 100);
			for (let i = 0; i < 4; i++) {
				vi.setSystemTime(Date.now() + 31_000);
				reportSectionOpen(10, 100);
			}
			await settle();
			expect(sent().filter((e) => e.type === "reader_section_open")).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});
});
