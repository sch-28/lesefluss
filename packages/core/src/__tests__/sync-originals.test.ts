import { describe, expect, it } from "vitest";
import { ORIGINAL_PART_BYTES, originalPartBytes, originalPartCount } from "../sync-originals";

describe("original file parts", () => {
	it("splits a file into equal parts with a shorter last one", () => {
		const bytes = 2 * ORIGINAL_PART_BYTES + 5;
		expect(originalPartCount(bytes)).toBe(3);
		expect(originalPartBytes(bytes, 1)).toBe(ORIGINAL_PART_BYTES);
		expect(originalPartBytes(bytes, 2)).toBe(ORIGINAL_PART_BYTES);
		expect(originalPartBytes(bytes, 3)).toBe(5);
	});

	it("keeps an exact multiple at full parts", () => {
		expect(originalPartCount(ORIGINAL_PART_BYTES)).toBe(1);
		expect(originalPartBytes(ORIGINAL_PART_BYTES, 1)).toBe(ORIGINAL_PART_BYTES);
		expect(originalPartCount(1)).toBe(1);
		expect(originalPartBytes(1, 1)).toBe(1);
	});
});
