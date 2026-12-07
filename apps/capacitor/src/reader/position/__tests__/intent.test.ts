// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ARMED_QUIET_MS, createIntent } from "../intent";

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
		expect(intent.scrollEnd(400)).toBe("foreign");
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

	it("a leave takes an open scroll once and closes its window; a resting finger has scrolled nothing", () => {
		const intent = createIntent();
		intent.press();
		expect(intent.takeOpenScroll()).toBe(false);
		intent.scroll();
		expect(intent.takeOpenScroll()).toBe(true);
		expect(intent.takeOpenScroll()).toBe(false);
		intent.release();
		expect(intent.inGesture()).toBe(false);
	});

	it("I18: an end the window and the aim do not explain is foreign, but never while an aim of the reader is pending", () => {
		const intent = createIntent();
		expect(intent.scrollEnd(300)).toBe("foreign");
		intent.aim(400);
		expect(intent.scrollEnd(300), "may be the reader's own scroll on its way").toBe("none");
		intent.rested();
		expect(intent.scrollEnd(300), "the aim came to rest: a later end is not its").toBe("foreign");
	});

	it("a tap that moves nothing commits nothing and leaves no window behind", () => {
		const intent = createIntent();
		intent.press();
		expect(intent.release()).toBe("none");
		intent.scroll();
		expect(intent.scrollEnd(100)).toBe("foreign");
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

	it("a re-aim keeps wheel input that has not scrolled yet: its scroll is still the user's", () => {
		const intent = createIntent();
		intent.wheel();
		intent.reaim(600);
		intent.scroll();
		expect(intent.scrollEnd(600)).toBe("aimed");
		intent.scroll();
		expect(intent.scrollEnd(640)).toBe("user");
	});

	it("a re-aim and the user's scroll ending as one scroll end there count as the user's", () => {
		const intent = createIntent();
		intent.key();
		intent.reaim(600);
		intent.scroll();
		expect(intent.scrollEnd(700)).toBe("user");
	});

	it("at 1 fps a key's scroll that arrives after the quiet time but before its frames landed is the user's", () => {
		let t = 0;
		const frames: (() => void)[] = [];
		const intent = createIntent(
			() => t,
			(done) => frames.push(done),
		);
		intent.key();
		t += 2 * ARMED_QUIET_MS;
		intent.scroll();
		expect(intent.scrollEnd(700)).toBe("user");
	});

	it("a key's scroll end that overtakes its scroll event is the user's, and the late event claims nothing", () => {
		const intent = createIntent();
		intent.key();
		expect(intent.scrollEnd(700)).toBe("user");
		intent.scroll();
		expect(intent.inGesture()).toBe(false);
		expect(intent.scrollEnd(700)).toBe("foreign");
	});

	it("a key that never scrolls stops claiming scrolls once its frames landed and its quiet time passed", () => {
		let t = 0;
		const frames: (() => void)[] = [];
		const intent = createIntent(
			() => t,
			(done) => frames.push(done),
		);
		intent.key();
		t += ARMED_QUIET_MS + 1;
		for (const landed of frames) landed();
		intent.scroll();
		expect(intent.scrollEnd(700)).toBe("foreign");
	});

	it("a wheel that never scrolls stops claiming scrolls once its quiet time passed", () => {
		let t = 0;
		const intent = createIntent(() => t);
		intent.wheel();
		intent.reaim(600);
		intent.scroll();
		expect(intent.scrollEnd(600)).toBe("aimed");
		t += ARMED_QUIET_MS + 1;
		intent.reaim(700);
		intent.scroll();
		expect(intent.scrollEnd(703)).toBe("none");
	});
});
