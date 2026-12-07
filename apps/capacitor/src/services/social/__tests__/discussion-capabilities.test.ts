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

	test("get states the last page on screen only when one is shown", async () => {
		await discussionClient.get(ID, undefined, 5);
		await discussionClient.get(ID);
		const [withPage] = authedFetch.mock.calls[0] ?? [];
		const [without] = authedFetch.mock.calls[1] ?? [];
		expect(new URL(withPage ?? "", "https://x.test").searchParams.get("through")).toBe("5");
		expect(new URL(without ?? "", "https://x.test").searchParams.has("through")).toBe(false);
	});

	test("a page comment posts its page and spot, with no revision", async () => {
		await discussionClient.post({
			buddyReadId: ID,
			anchor: { kind: "page", page: 2, x: 0.3, y: 0.4 },
			body: "x",
		});
		const init = authedFetch.mock.calls[0]?.[1] as { body?: string } | undefined;
		const body = JSON.parse(init?.body ?? "{}");
		expect(body.anchor).toEqual({ kind: "page", page: 2, x: 0.3, y: 0.4 });
		expect(body).not.toHaveProperty("contentRev");
	});
});
