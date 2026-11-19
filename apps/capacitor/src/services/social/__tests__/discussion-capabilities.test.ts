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

const { discussionClient } = await import("../buddy-read-discussion");

const ID = "00000000-0000-4000-8000-000000000001";

describe("discussion calls state what the app reads", () => {
	beforeEach(() => authedFetch.mockClear());

	test.each([
		["get", () => discussionClient.get(ID, 1)],
		[
			"post",
			() =>
				discussionClient.post({
					buddyReadId: ID,
					anchor: { kind: "chapter", startWord: 3 },
					body: "x",
					contentRev: 1,
				}),
		],
		["share", () => discussionClient.share({ buddyReadId: ID, highlightId: "h" })],
	])("%s sends the sync capabilities", async (_name, call) => {
		await call();
		const init = authedFetch.mock.calls[0]?.[1];
		expect(new Headers(init?.headers).get(SYNC_CAPABILITIES_HEADER)).toBe(formatSyncCapabilities());
	});

	test("get and post state the revision of the viewer's copy", async () => {
		await discussionClient.get(ID, 3);
		await discussionClient.post({
			buddyReadId: ID,
			anchor: { kind: "chapter", startWord: 3 },
			body: "x",
			contentRev: 3,
		});
		const [getPath] = authedFetch.mock.calls[0] ?? [];
		const postInit = authedFetch.mock.calls[1]?.[1] as { body?: string } | undefined;
		expect(new URL(getPath ?? "", "https://x.test").searchParams.get("rev")).toBe("3");
		expect(JSON.parse(postInit?.body ?? "{}")).toMatchObject({ contentRev: 3 });
	});

	test("get states no revision while the copy is not known", async () => {
		await discussionClient.get(ID);
		const [getPath] = authedFetch.mock.calls[0] ?? [];
		expect(new URL(getPath ?? "", "https://x.test").searchParams.has("rev")).toBe(false);
	});
});
