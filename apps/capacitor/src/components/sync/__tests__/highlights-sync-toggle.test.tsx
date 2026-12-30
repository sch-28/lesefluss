import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	isLoggedIn: true,
	serverSharing: true as boolean | null,
	save: vi.fn(),
	list: vi.fn(),
	unshareAll: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("@/contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: state.isLoggedIn }),
}));
vi.mock("@/components/toast", () => ({ toast: { error: state.toastError } }));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: { syncHighlights: true } }),
		useSaveSettings: () => ({ mutate: state.save }),
	},
}));
vi.mock("@/services/social/profile-highlights", () => ({
	profileHighlightsClient: { list: state.list },
	unshareAll: state.unshareAll,
}));
vi.mock("@/services/sync/server-shares", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/sync/server-shares")>()),
	getServerSharesHighlights: async () => state.serverSharing,
}));
vi.mock("@/components/confirm-dialog", () => ({
	ConfirmDialog: (p: {
		open: boolean;
		title: string;
		description: string;
		confirmLabel: string;
		onConfirm: () => void;
	}) =>
		p.open ? (
			<div data-testid="confirm">
				{p.title} {p.description}
				<button type="button" onClick={p.onConfirm}>
					{p.confirmLabel}
				</button>
			</div>
		) : null,
}));
vi.mock("@/components/app-shell/toggle-row", () => ({
	ToggleRow: (p: { title: string; onCheckedChange: (v: boolean) => void }) => (
		<button type="button" onClick={() => p.onCheckedChange(false)}>
			{p.title}
		</button>
	),
}));

const { HighlightsSyncToggle } = await import("../highlights-sync-toggle");

const shares = [{ highlightId: "h1" }, { highlightId: "h2" }];
let view: Rendered | undefined;
beforeEach(() => {
	state.isLoggedIn = true;
	state.serverSharing = true;
	state.save.mockReset();
	state.list.mockReset().mockResolvedValue({ shares, sharingSuspended: false });
	state.unshareAll.mockReset().mockResolvedValue(undefined);
	state.toastError.mockReset();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function turnOff(): Promise<Rendered> {
	view = await render((<HighlightsSyncToggle />) as React.ReactElement);
	await click(view.getButton("Highlights"));
	await flush();
	return view;
}

describe("HighlightsSyncToggle", () => {
	it("turns off at once when nothing is shared", async () => {
		state.list.mockResolvedValue({ shares: [], sharingSuspended: false });
		await turnOff();
		expect(state.save).toHaveBeenCalledWith({ syncHighlights: false });
	});

	it("asks first when highlights are shared, and unshares them on confirm", async () => {
		const v = await turnOff();
		expect(state.save).not.toHaveBeenCalled();
		expect(v.text()).toContain("2 highlights with friends");
		expect(v.text()).toContain("permanently removed");
		await click(v.getButton("Remove and stop"));
		expect(state.unshareAll).toHaveBeenCalledWith(shares);
		expect(state.save).toHaveBeenCalledWith({ syncHighlights: false });
	});

	it("keeps sync on and says so when unsharing fails", async () => {
		state.unshareAll.mockRejectedValue(new Error("offline"));
		const v = await turnOff();
		await click(v.getButton("Remove and stop"));
		expect(state.save).not.toHaveBeenCalled();
		expect(state.toastError).toHaveBeenCalledWith(expect.stringContaining("stays on"));
	});

	it("keeps sync on when the shares can't be checked", async () => {
		state.list.mockRejectedValue(new TypeError("Failed to fetch"));
		await turnOff();
		expect(state.save).not.toHaveBeenCalled();
		expect(state.toastError).toHaveBeenCalled();
	});

	it("turns off offline when the last check found nothing shared", async () => {
		state.list.mockResolvedValue({ shares: [], sharingSuspended: false });
		const v = await turnOff();
		state.list.mockRejectedValue(new TypeError("Failed to fetch"));
		await click(v.getButton("Highlights"));
		await flush();
		expect(state.save).toHaveBeenCalledTimes(2);
		expect(state.toastError).not.toHaveBeenCalled();
	});

	it("turns off without asking when signed out", async () => {
		state.isLoggedIn = false;
		await turnOff();
		expect(state.list).not.toHaveBeenCalled();
		expect(state.save).toHaveBeenCalledWith({ syncHighlights: false });
	});

	it("still asks before the first pull has said whether the server shares", async () => {
		state.serverSharing = null;
		await turnOff();
		expect(state.list).toHaveBeenCalled();
		expect(state.save).not.toHaveBeenCalled();
	});

	it("turns off without asking a server that shares no highlights (LESE-421.1)", async () => {
		state.serverSharing = false;
		await turnOff();
		expect(state.list).not.toHaveBeenCalled();
		expect(state.toastError).not.toHaveBeenCalled();
		expect(state.save).toHaveBeenCalledWith({ syncHighlights: false });
	});
});
