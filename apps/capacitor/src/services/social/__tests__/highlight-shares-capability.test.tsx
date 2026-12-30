import { beforeEach, describe, expect, test, vi } from "vitest";
import { flush, render } from "../../../test/render";

const state = vi.hoisted(() => ({ serverSharing: false as boolean | null }));
const authedFetch = vi.fn(async (_path: string) =>
	Response.json({ shares: [], sharingSuspended: false }),
);
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: (path: string) => authedFetch(path),
}));
vi.mock("../../sync/server-shares", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../sync/server-shares")>()),
	getServerSharesHighlights: async () => state.serverSharing,
}));
const pushSync = vi.fn(async () => {});
vi.mock("../../sync", () => ({ pushSync: () => pushSync() }));

const { pushBeforeShare, useOwnHighlightShares } = await import("../profile-highlights");

function Probe() {
	const shares = useOwnHighlightShares(true);
	return <span>{shares.data ? "loaded" : "none"}</span>;
}

describe("the friends-share lookup", () => {
	beforeEach(() => authedFetch.mockClear());

	test("never asks a server that does not share highlights", async () => {
		state.serverSharing = false;
		const view = await render(<Probe />);
		await flush();
		expect(authedFetch).not.toHaveBeenCalled();
		expect(view.text()).toBe("none");
		view.unmount();
	});

	test.each([
		["the last pull found a server that shares them", true],
		["no pull has run yet", null],
	])("asks once %s", async (_name, serverSharing) => {
		state.serverSharing = serverSharing;
		const view = await render(<Probe />);
		await flush();
		await flush();
		expect(authedFetch).toHaveBeenCalledTimes(1);
		expect(view.text()).toBe("loaded");
		view.unmount();
	});
});

describe("the push before a share", () => {
	test("is quiet: a failed push neither throws nor stops the share", async () => {
		pushSync.mockRejectedValueOnce(new Error("offline"));
		await expect(pushBeforeShare()).resolves.toBeUndefined();
		expect(pushSync).toHaveBeenCalled();
	});
});
