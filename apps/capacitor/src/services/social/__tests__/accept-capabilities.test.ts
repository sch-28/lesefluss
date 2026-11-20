import { formatSyncCapabilities, SYNC_CAPABILITIES_HEADER } from "@lesefluss/core";
import { beforeEach, describe, expect, test, vi } from "vitest";

const authedFetch = vi.fn(async (_path: string, _init?: { headers?: Record<string, string> }) =>
	Response.json({}),
);
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: (path: string, init?: { headers?: Record<string, string> }) =>
		authedFetch(path, init),
}));

const { sharesClient } = await import("../shares");
const { buddyReadsClient } = await import("../buddy-reads");

const ID = "00000000-0000-4000-8000-000000000001";

describe("accepting a book states what the app reads", () => {
	beforeEach(() => authedFetch.mockClear());

	test.each([
		["a share", () => sharesClient.respond({ shareId: ID, action: "accept" })],
		["a buddy read invite", () => buddyReadsClient.respond({ inviteId: ID, action: "accept" })],
	])("%s sends the sync capabilities", async (_name, call) => {
		await call();
		const init = authedFetch.mock.calls[0]?.[1];
		expect(new Headers(init?.headers).get(SYNC_CAPABILITIES_HEADER)).toBe(formatSyncCapabilities());
	});
});
