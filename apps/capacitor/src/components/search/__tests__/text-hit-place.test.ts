import { describe, expect, it } from "vitest";
import { textHitPlaceLine } from "../text-hit-place";

describe("textHitPlaceLine", () => {
	it("writes the share in the app's one percent format, as highlight rows do", () => {
		expect(textHitPlaceLine({ word: 1, chapter: "Two", share: 49.6 })).toBe("Two · 50%");
		expect(textHitPlaceLine({ word: 1, chapter: null, share: 100.4 }, 2)).toBe(
			"100% · +2 more passages",
		);
		expect(textHitPlaceLine(null, 2)).toBe("+2 more passages");
		expect(textHitPlaceLine({ word: 1, chapter: "Two", share: 50 }, 1, "Moby Dick")).toBe(
			"Moby Dick · Two · 50% · +1 more passage",
		);
	});
});
