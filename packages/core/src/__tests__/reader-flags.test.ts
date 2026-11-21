import { describe, expect, it } from "vitest";
import { DEFAULT_READER_FLAGS, parseReaderFlags, remoteReaderFor } from "../reader-flags";

const flags = parseReaderFlags({
	v: 1,
	readerDefault: "new",
	legacy: { contentHashes: ["h1"], originKeyPrefixes: ["serial:royalroad"], formatVersionBelow: 2 },
});
if (!flags) throw new Error("fixture rejected");
const book = { contentHash: "h9", originKey: "file:x", formatVersion: 3 };

describe("the remote reader flag", () => {
	it("sends a book back to the legacy reader by content hash, origin key prefix or format version", () => {
		expect(remoteReaderFor(flags, book)).toBe("new");
		expect(remoteReaderFor(flags, { ...book, contentHash: "h1" })).toBe("legacy");
		expect(remoteReaderFor(flags, { ...book, originKey: "serial:royalroad:123" })).toBe("legacy");
		expect(remoteReaderFor(flags, { ...book, formatVersion: 1 })).toBe("legacy");
		expect(remoteReaderFor(flags, { contentHash: null, originKey: null, formatVersion: 0 })).toBe(
			"legacy",
		);
	});

	it("falls back to the flag's default for an unmatched book", () => {
		expect(remoteReaderFor({ ...flags, readerDefault: "legacy" }, book)).toBe("legacy");
		expect(remoteReaderFor(DEFAULT_READER_FLAGS, { ...book, formatVersion: 0 })).toBe("new");
	});

	it("rejects a value off the schema", () => {
		expect(parseReaderFlags(null)).toBeNull();
		expect(parseReaderFlags({ ...flags, readerDefault: "old" })).toBeNull();
		expect(
			parseReaderFlags({ ...flags, legacy: { contentHashes: [""], originKeyPrefixes: [] } }),
		).toBeNull();
		expect(parseReaderFlags({ v: 1, readerDefault: "new" })).toBeNull();
	});
});
