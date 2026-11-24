import { describe, expect, it } from "vitest";
import { NO_FOLLOW_SWIPE_COMMIT_PX, swipeAxis, swipeTurn } from "../swipe";

describe("swipe rules", () => {
	it("a drag inside the 8px slop is still a tap, then locks to its larger axis", () => {
		expect(swipeAxis(7, -7)).toBeNull();
		expect(swipeAxis(8, 3)).toBe("horizontal");
		expect(swipeAxis(-3, 8)).toBe("vertical");
		expect(swipeAxis(8, 8)).toBe("vertical");
	});

	it("commits left to the next page and right to the previous, at the threshold", () => {
		expect(swipeTurn(-NO_FOLLOW_SWIPE_COMMIT_PX, NO_FOLLOW_SWIPE_COMMIT_PX)).toBe(1);
		expect(swipeTurn(NO_FOLLOW_SWIPE_COMMIT_PX, NO_FOLLOW_SWIPE_COMMIT_PX)).toBe(-1);
		expect(swipeTurn(39, NO_FOLLOW_SWIPE_COMMIT_PX)).toBe(0);
	});
});
