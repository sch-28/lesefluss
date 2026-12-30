import { describe, expect, it } from "vitest";
import { textHitPlaceParts } from "../text-hit-place";

describe("textHitPlaceParts", () => {
	it("writes the share in the app's one percent format, as highlight rows do", () => {
		expect(textHitPlaceParts({ word: 1, chapter: "Two", share: 49.6 })).toEqual({
			place: "Two · 50%",
			more: null,
		});
		expect(textHitPlaceParts({ word: 1, chapter: null, share: 100.4 }, 2)).toEqual({
			place: "100%",
			more: "+2 more passages",
		});
		expect(textHitPlaceParts(null, 2)).toEqual({ place: "", more: "+2 more passages" });
		expect(textHitPlaceParts({ word: 1, chapter: "Two", share: 50 }, 1)).toEqual({
			place: "Two · 50%",
			more: "+1 more passage",
		});
	});
});
