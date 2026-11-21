import { DEFAULT_READER_FLAGS } from "@lesefluss/core";
import { describe, expect, test, vi } from "vitest";
import { readerFlagsFromEnv } from "./reader-flags";

const flags = {
	v: 3,
	readerDefault: "new",
	legacy: { contentHashes: ["abc"], originKeyPrefixes: ["gutenberg:"], formatVersionBelow: 2 },
};

describe("readerFlagsFromEnv", () => {
	test("serves a valid READER_FLAGS value as it is", () => {
		expect(readerFlagsFromEnv(JSON.stringify(flags))).toEqual(flags);
	});

	test("serves the all-new default when the value is unset, not JSON or off the schema", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(readerFlagsFromEnv(undefined)).toEqual(DEFAULT_READER_FLAGS);
		expect(readerFlagsFromEnv("  ")).toEqual(DEFAULT_READER_FLAGS);
		expect(readerFlagsFromEnv("{legacy")).toEqual(DEFAULT_READER_FLAGS);
		expect(readerFlagsFromEnv(JSON.stringify({ ...flags, readerDefault: "old" }))).toEqual(
			DEFAULT_READER_FLAGS,
		);
		expect(warn).toHaveBeenCalledTimes(2);
		warn.mockRestore();
	});
});
