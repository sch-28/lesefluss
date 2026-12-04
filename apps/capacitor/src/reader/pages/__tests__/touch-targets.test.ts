import { describe, expect, it, vi } from "vitest";
import { touchTargets } from "../touch-targets";

const touchEvent = (type: string, target: EventTarget, fingers: number, changed = fingers) => {
	const event = new Event(type, { bubbles: true, cancelable: true });
	const touches = Array.from({ length: fingers }, () => ({ target }));
	Object.defineProperty(event, "touches", { value: touches });
	Object.defineProperty(event, "changedTouches", { value: changed ? touches.slice(-changed) : [] });
	return event as TouchEvent;
};

describe("a touch's own nodes (LESE-345)", () => {
	it("hears a finger's moves once, also once its node left the strip, and lets the node go when every finger lifted", () => {
		const strip = document.createElement("div");
		const page = document.createElement("canvas");
		strip.append(page);
		document.body.append(strip);
		const onMove = vi.fn();
		const onEnd = vi.fn();
		const fingers = touchTargets(strip, onMove, onEnd);
		const stop = fingers.listen();

		fingers.follow(touchEvent("touchstart", page, 2));
		page.dispatchEvent(touchEvent("touchmove", page, 2));
		expect(onMove, "heard at the node and the strip, handled once").toHaveBeenCalledTimes(1);

		page.remove();
		page.dispatchEvent(touchEvent("touchmove", page, 2));
		expect(onMove, "a detached node's move still arrives").toHaveBeenCalledTimes(2);
		page.dispatchEvent(touchEvent("touchend", page, 0, 0));
		expect(onEnd).toHaveBeenCalledTimes(1);

		page.dispatchEvent(touchEvent("touchmove", page, 2));
		expect(onMove, "every finger lifted: the node is let go").toHaveBeenCalledTimes(2);
		stop();
		strip.remove();
	});
});
