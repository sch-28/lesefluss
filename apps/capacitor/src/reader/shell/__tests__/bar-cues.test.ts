// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { barCues, barTap } from "../bar-cues";

describe("bar cues", () => {
	it("LESE-245: a scroll tap shows the bar anywhere, a page tap toggles it from the middle third only", () => {
		const cues = barCues();
		const heard = vi.fn();
		const stop = cues.onBarCue(heard);
		const view = { getBoundingClientRect: () => ({ left: 0, width: 300 }) } as HTMLElement;
		barTap(cues, view, false)(10);
		barTap(cues, view, true)(10);
		barTap(cues, view, true)(290);
		barTap(cues, view, true)(150);
		expect(heard.mock.calls).toEqual([["show"], ["toggle"]]);
		stop();
		barTap(cues, view, false)(10);
		expect(heard).toHaveBeenCalledTimes(2);
	});
});
