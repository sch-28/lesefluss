// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createIntent } from "../intent";

describe("scroll intent (ac-3)", () => {
	it("an aim whose scroll end never came does not swallow the user's next scroll end", () => {
		const intent = createIntent();
		intent.aim(400);
		intent.scroll();
		intent.wheel();
		intent.scroll();
		expect(intent.scrollEnd(400)).toBe("user");
	});

	it("attributes by target: one end at the aim is the reader's, a second end is nobody's", () => {
		const intent = createIntent();
		intent.aim(400);
		intent.scroll();
		expect(intent.scrollEnd(400)).toBe("aimed");
		expect(intent.scrollEnd(400)).toBe("none");
	});

	it("an end short of the aim does not use the aim up", () => {
		const intent = createIntent();
		intent.aim(400);
		expect(intent.scrollEnd(250)).toBe("none");
		expect(intent.scrollEnd(400)).toBe("aimed");
	});

	it("the reader's own scrolling neither opens nor moves a user window", () => {
		const intent = createIntent();
		intent.aim(400);
		intent.scroll();
		expect(intent.inGesture()).toBe(false);
		expect(intent.scrollEnd(310)).toBe("none");
	});

	it("user input during the reader's own scroll takes it over", () => {
		const intent = createIntent();
		intent.aim(400);
		intent.scroll();
		intent.press();
		intent.scroll();
		expect(intent.release()).toBe("none");
		expect(intent.scrollEnd(400)).toBe("user");
	});

	it("an end while the finger is down waits for the release", () => {
		const intent = createIntent();
		intent.press();
		intent.scroll();
		expect(intent.scrollEnd(100)).toBe("none");
		expect(intent.inGesture()).toBe(true);
		expect(intent.release()).toBe("user");
		expect(intent.inGesture()).toBe(false);
	});

	it("a tap that moves nothing commits nothing and leaves no window behind", () => {
		const intent = createIntent();
		intent.press();
		expect(intent.release()).toBe("none");
		intent.scroll();
		expect(intent.scrollEnd(100)).toBe("none");
	});

	it("a tap that stops a fling keeps the window until the fling's end", () => {
		const intent = createIntent();
		intent.press();
		intent.scroll();
		expect(intent.release()).toBe("none");
		intent.scroll();
		expect(intent.inGesture()).toBe(true);
		intent.press();
		expect(intent.release()).toBe("none");
		expect(intent.scrollEnd(800)).toBe("user");
	});

	it("a jump closes a user window", () => {
		const intent = createIntent();
		intent.wheel();
		intent.scroll();
		intent.aim(900);
		expect(intent.inGesture()).toBe(false);
		expect(intent.scrollEnd(900)).toBe("aimed");
	});

	it("a relayout closes a window that has not moved anything", () => {
		const intent = createIntent();
		intent.key();
		intent.interrupt();
		intent.scroll();
		expect(intent.scrollEnd(100)).toBe("none");
	});
});
