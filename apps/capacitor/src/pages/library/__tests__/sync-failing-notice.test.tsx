import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async () => ({ value: null }),
		set: async () => {},
		remove: async () => {},
	},
}));
const network = vi.hoisted(() => ({ isOnline: true }));
vi.mock("../../../utils/reconnect", () => ({ isOnlineNow: () => true }));
vi.mock("../../../services/social/cache", () => ({ useIsOnline: () => network.isOnline }));

const { _resetSyncHealthForTests, recordSyncFailure, recordSyncSuccess } = await import(
	"../../../services/sync/sync-health"
);
const { SyncFailingNotice, useSyncFailingNotice } = await import("../sync-failing-notice");

const { formatSince } = await import("../../../utils/date-utils");
const onRetry = vi.fn();

function Library({ isLoggedIn = true }: { isLoggedIn?: boolean }) {
	const notice = useSyncFailingNotice(isLoggedIn);
	if (!notice.isShown) return null;
	return (
		<SyncFailingNotice
			lastSyncedAt={notice.lastSyncedAt}
			isSyncing={false}
			onRetry={onRetry}
			onDismiss={notice.dismiss}
		/>
	);
}

const HOURS_AGO = Date.now() - 3 * 3_600_000;
let view: Rendered | undefined;

beforeEach(async () => {
	_resetSyncHealthForTests();
	network.isOnline = true;
	await recordSyncSuccess(HOURS_AGO);
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const failTimes = (n: number) =>
	act(() => {
		for (let i = 0; i < n; i++) recordSyncFailure(new TypeError("Failed to fetch"));
	});

describe("the library's not-synced line (LESE-422)", () => {
	it("says since when nothing synced and retries, then goes after the next good sync", async () => {
		view = await render(<Library />);
		expect(view.text()).toBe("");
		await failTimes(1);
		expect(view.text()).toContain(
			`Not synced since ${formatSince(HOURS_AGO)}. Your changes are only on this device for now. · Retry`,
		);
		expect(view.text()).not.toMatch(/safe|saved/i);
		await act(async () => view?.getButton("Retry").click());
		expect(onRetry).toHaveBeenCalledOnce();
		await act(() => recordSyncSuccess());
		expect(view.text()).toBe("");
	});

	it("adds no second period after a time that ends in one", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const clock = vi.spyOn(Date.prototype, "toLocaleTimeString").mockReturnValue("8:05 p.m.");
		try {
			// Same day, so the line shows a clock time.
			vi.setSystemTime(new Date(2026, 11, 21, 21, 0));
			await act(() => recordSyncSuccess(new Date(2026, 11, 21, 20, 5).getTime()));
			view = await render(<Library />);
			await failTimes(1);
			expect(view.text()).toContain(".m. Your changes are only on this device for now.");
			expect(view.text()).not.toContain("..");
		} finally {
			clock.mockRestore();
			vi.useRealTimers();
		}
	});

	it("says not synced yet when this account never synced", async () => {
		await act(() => _resetSyncHealthForTests());
		view = await render(<Library />);
		await failTimes(1);
		expect(view.text()).toContain(
			"Not synced yet. Your changes are only on this device for now. · Retry",
		);
	});

	it("shows after one failure once the last good sync turns 30 min old", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		try {
			await act(() => recordSyncSuccess(Date.now() - 29 * 60_000));
			view = await render(<Library />);
			await failTimes(1);
			expect(view.text()).toBe("");
			await act(async () => vi.advanceTimersByTime(60_000 + 1));
			expect(view.text()).toContain("Not synced since");
		} finally {
			vi.useRealTimers();
		}
	});

	it("shows nothing offline or signed out", async () => {
		network.isOnline = false;
		view = await render(<Library />);
		await failTimes(3);
		expect(view.text()).toBe("");
		network.isOnline = true;
		await view.rerender(<Library isLoggedIn={false} />);
		expect(view.text()).toBe("");
	});

	it("stays dismissed for this streak and returns for one after a good sync", async () => {
		view = await render(<Library />);
		await failTimes(3);
		await act(async () => view?.getButton("Dismiss").click());
		expect(view.text()).toBe("");
		await failTimes(1);
		expect(view.text()).toBe("");
		await act(() => recordSyncSuccess());
		await failTimes(3);
		expect(view.text()).toContain("Not synced since");
	});
});
