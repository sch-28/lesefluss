import { describe, expect, test } from "vitest";
import { revisionContentHash, sha256Hex } from "../content-hash";

// Computed with node:crypto createHash("sha256"), as the server stored them before
// the hash moved here: recorded hashes must keep matching.
const PINNED: [string, number | undefined, string][] = [
	[
		"one two three four five",
		undefined,
		"469d7cfed69353e9d61ad80fbd5227131e1778773929f5cc0e49f9e5bb5b2414",
	],
	["中文，标点。「引用」", 2, "314dcb221f736d7be7f26382578a86c717930c3d74068ddb715e1928c3d4d4c0"],
	["a".repeat(53), 1, "ceb087819e2970e00c29769de5959a66bd77dba22fc564f4a252d7ce40302f32"],
	["a".repeat(54), 1, "4cc22437332ff507f84507822cbf663ab3a3b8af42c2f39e33b952964f3971f9"],
	["a".repeat(62), 1, "62e35d2c0b566e4d60b4d52a6c5d257ed3e5d1d9351c48e75119fab0733bc605"],
	[
		"😀 lone \ud800 surrogate",
		1,
		"0505c95e1a54073b3ff032d2862ab00821182f6b9c8d74ea56411bd1718c3811",
	],
];

describe("revisionContentHash", () => {
	test.each(PINNED)("%j under tokenizer %s keeps the hash the server recorded", (text, v, hash) => {
		expect(revisionContentHash(text, v)).toBe(hash);
	});

	test("an absent tokenizer version hashes as version 1", () => {
		expect(revisionContentHash("x", null)).toBe(revisionContentHash("x", 1));
		expect(revisionContentHash("x", 2)).not.toBe(revisionContentHash("x", 1));
	});

	test("sha256 of nothing is the standard empty digest", () => {
		expect(sha256Hex(new Uint8Array())).toBe(
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		);
	});
});
