// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isProgressCollapsed } from "./progress-collapse";

describe("progress bar collapse", () => {
	it("LESE-245: rests unless shown, in RSVP or on a spread", () => {
		const bar = { isShown: false, isRsvp: false, isSpread: false };
		expect(isProgressCollapsed(bar)).toBe(true);
		expect(isProgressCollapsed({ ...bar, isShown: true })).toBe(false);
		expect(isProgressCollapsed({ ...bar, isRsvp: true })).toBe(false);
		expect(isProgressCollapsed({ ...bar, isSpread: true })).toBe(false);
	});
});
