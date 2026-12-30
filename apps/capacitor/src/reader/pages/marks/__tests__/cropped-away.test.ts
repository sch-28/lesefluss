import { describe, expect, it } from "vitest";
import { isCroppedAway } from "../cropped-away";
import type { MarkShape } from "../mark-model";

const crop = { x: 0.2, y: 0.1, width: 0.6, height: 0.8 };
const pen = (pts: number[]): MarkShape => ({
	kind: "pen",
	color: "blue",
	width: "thin",
	geom: { pts },
	text: null,
});
const note = (x: number, y: number): MarkShape => ({
	kind: "text",
	color: "blue",
	width: "thin",
	geom: { x, y, w: 3500 },
	text: "aside",
});

describe("a drawing the cropped margins hide (LESE-432.4)", () => {
	it("is one that lies in the margin or runs into it, not one that only pokes past the edge", () => {
		expect(isCroppedAway(pen([3000, 3000, 7000, 7000]), 0, crop)).toBe(false);
		expect(isCroppedAway(pen([1900, 3000, 7000, 7000]), 0, crop)).toBe(false);
		expect(isCroppedAway(pen([500, 3000, 1500, 3000]), 0, crop)).toBe(true);
		expect(isCroppedAway(pen([500, 3000, 7000, 7000]), 0, crop)).toBe(true);
		expect(isCroppedAway(pen([1850, 3000, 1900, 3000]), 0, crop)).toBe(true);
		expect(isCroppedAway(pen([8100, 3000, 8150, 3000]), 0, crop)).toBe(true);
	});

	it("is a note that starts in the margin, not one placed on the trimmed edge", () => {
		expect(isCroppedAway(note(8001, 5000), 0, crop)).toBe(false);
		expect(isCroppedAway(note(8300, 5000), 0, crop)).toBe(true);
		expect(isCroppedAway(note(5000, 9500), 0, crop)).toBe(true);
	});

	it("is found on a turned page, whose crop turned with it", () => {
		expect(isCroppedAway(note(5000, 500), 0, { x: 0, y: 0, width: 0.9, height: 1 })).toBe(false);
		expect(isCroppedAway(note(5000, 500), 90, { x: 0, y: 0, width: 0.9, height: 1 })).toBe(true);
	});
});
