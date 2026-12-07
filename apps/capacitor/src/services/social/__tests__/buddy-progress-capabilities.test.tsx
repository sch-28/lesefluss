import { formatSyncCapabilities, SYNC_CAPABILITIES_HEADER } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const authedFetch = vi.fn(async (_path: string, _init?: { headers?: Record<string, string> }) =>
	Response.json({}),
);
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: (path: string, init?: { headers?: Record<string, string> }) =>
		authedFetch(path, init),
}));

const { buddyReadsClient } = await import("../buddy-reads");
const { useLiveBoard } = await import("../live");

const ID = "00000000-0000-4000-8000-000000000001";

const sentRev = (call = 0) =>
	new URL(authedFetch.mock.calls[call]?.[0] ?? "", "https://x.test").searchParams.get("rev");
const sentCapabilities = (call = 0) =>
	new Headers(authedFetch.mock.calls[call]?.[1]?.headers).get(SYNC_CAPABILITIES_HEADER);

function LiveBoard({ contentRev }: { contentRev?: number }) {
	useLiveBoard(ID, true, contentRev);
	return null;
}

describe("buddy positions are asked for in the viewer's revision", () => {
	let rendered: Rendered | null = null;
	beforeEach(() => authedFetch.mockClear());
	afterEach(() => {
		rendered?.unmount();
		rendered = null;
	});

	test("the read and its progress send the sync capabilities", async () => {
		await buddyReadsClient.get(ID);
		await buddyReadsClient.progress(ID, 2);
		expect([sentCapabilities(0), sentCapabilities(1)]).toEqual([
			formatSyncCapabilities(),
			formatSyncCapabilities(),
		]);
	});

	test("progress states the revision of the viewer's copy, and none while it is not known", async () => {
		await buddyReadsClient.progress(ID, 3);
		await buddyReadsClient.progress(ID);
		expect([sentRev(0), sentRev(1)]).toEqual(["3", null]);
	});

	test("the live board states the viewer's revision with its capabilities", async () => {
		rendered = await render(<LiveBoard contentRev={3} />);
		expect(sentRev()).toBe("3");
		expect(sentCapabilities()).toBe(formatSyncCapabilities());
	});
});
