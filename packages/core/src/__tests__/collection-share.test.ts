// @vitest-environment node
import { describe, expect, it } from "vitest";
import { collectionShareMatcher } from "../collection-share";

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
