import { describe, expect, it } from "vitest";
import { memberNumber } from "../member-number";

describe("memberNumber", () => {
	it("takes the member's own #N first", () => {
		expect(memberNumber(2, true, 5)).toBe(2);
		expect(memberNumber(2, false, 5)).toBe(2);
	});

	it("falls back to the book's series number only in a series", () => {
		expect(memberNumber(null, true, 3)).toBe(3);
		expect(memberNumber(null, false, 3)).toBeNull();
		expect(memberNumber(null, true, null)).toBeNull();
	});
});
