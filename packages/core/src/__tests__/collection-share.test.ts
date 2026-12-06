// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CollectionShareBodySchema, collectionShareMatcher } from "../collection-share";

const SHA = "3a".repeat(32);

describe("collectionShareMatcher", () => {
	it("is HMAC-SHA256 keyed with the share's key bytes (RFC 4231, test case 1)", async () => {
		const digest = await collectionShareMatcher("0b".repeat(20));
		expect(await digest("Hi There")).toBe(
			"b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
		);
	});

	it("gives one file a different digest under every key", async () => {
		const a = await collectionShareMatcher("01".repeat(32));
		const b = await collectionShareMatcher("02".repeat(32));
		expect(await a(SHA)).not.toBe(await b(SHA));
		expect(await a(SHA)).not.toBe(SHA);
		expect(await a(SHA)).toBe(await a(SHA));
	});
});

describe("a shared list's storage places", () => {
	const body = (storage: unknown) => ({
		recipientId: "friend",
		collectionId: "list",
		name: "Comics",
		entries: [{ title: "Atlas", number: 1, storage }],
	});

	it("are optional, and carry only a connection id and a plain path", () => {
		expect(CollectionShareBodySchema.safeParse(body(undefined)).success).toBe(true);
		const parsed = CollectionShareBodySchema.parse(
			body({ connectorId: "a1b2c3d4", path: "comics/atlas.cbz", key: "secret" }),
		);
		expect(parsed.entries[0]?.storage).toEqual({
			connectorId: "a1b2c3d4",
			path: "comics/atlas.cbz",
		});
		expect(
			CollectionShareBodySchema.safeParse(
				body({ connectorId: "a1b2c3d4", path: "/opds/books/1/file?fmt=pdf" }),
			).success,
		).toBe(true);
	});

	it.each([
		["a bad connection id", { connectorId: "NOT-AN-ID", path: "comics/atlas.cbz" }],
		["a parent segment", { connectorId: "a1b2c3d4", path: "comics/../secret.cbz" }],
		["an encoded parent segment", { connectorId: "a1b2c3d4", path: "comics/%2e%2e/secret.cbz" }],
		["an address", { connectorId: "a1b2c3d4", path: "https://evil.example/x.cbz" }],
		["a backslash", { connectorId: "a1b2c3d4", path: "comics\\atlas.cbz" }],
		["an empty path", { connectorId: "a1b2c3d4", path: "" }],
	])("refuse %s", (_, storage) => {
		expect(CollectionShareBodySchema.safeParse(body(storage)).success).toBe(false);
	});
});
