import { describe, expect, it, vi } from "vitest";
import { createPositionController } from "./position-controller";

const make = (word = 10, wordCount = 100) => {
	const save = vi.fn();
	return { pc: createPositionController({ word, wordCount, save }), save };
};

describe("position controller", () => {
	it("never saves on creation and clamps the seed", () => {
		const { pc, save } = make(500);
		expect(pc.word()).toBe(99);
		expect(save).not.toHaveBeenCalled();
	});

	it("saves each navigation from the owner, in order", () => {
		const { pc, save } = make();
		for (let w = 11; w <= 30; w++) pc.navigate(w, "page-turn", "view");
		expect(save).toHaveBeenCalledTimes(20);
		expect(save.mock.lastCall).toEqual([30, "page-turn"]);
		expect(pc.word()).toBe(30);
	});

	it("refuses navigation from a non-owner, so a following view cannot save", () => {
		const { pc, save } = make();
		pc.take("voice");
		expect(pc.navigate(42, "scroll", "view")).toBe(false);
		expect(pc.navigate(43, "voice", "voice")).toBe(true);
		pc.take("view");
		expect(pc.word()).toBe(43);
		expect(save.mock.calls).toEqual([[43, "voice"]]);
	});

	it("keeps the word across an RSVP round trip without a save on the switch", () => {
		const { pc, save } = make();
		pc.take("rsvp");
		pc.navigate(20, "rsvp", "rsvp");
		pc.navigate(21, "rsvp", "rsvp");
		pc.take("view");
		expect(pc.word()).toBe(21);
		expect(save).toHaveBeenCalledTimes(2);
	});

	it("a jump preview moves without saving and returns to the kept word", () => {
		const { pc, save } = make();
		pc.take("preview");
		pc.navigate(80, "jump", "preview");
		expect(pc.word()).toBe(10);
		expect(pc.endPreview()).toBe(10);
		expect(pc.owner()).toBe("view");
		expect(save).not.toHaveBeenCalled();
	});

	it("taking preview twice keeps the first kept word", () => {
		const { pc } = make();
		pc.take("preview");
		pc.navigate(50, "jump", "preview");
		pc.take("preview");
		expect(pc.endPreview()).toBe(10);
	});

	it("rejects out-of-range and non-finite words", () => {
		const { pc, save } = make();
		expect(pc.navigate(-1, "scroll", "view")).toBe(false);
		expect(pc.navigate(100, "scroll", "view")).toBe(false);
		expect(pc.navigate(Number.NaN, "scroll", "view")).toBe(false);
		expect(save).not.toHaveBeenCalled();
	});

	it("an empty book never saves", () => {
		const { pc, save } = make(0, 0);
		expect(pc.navigate(0, "scroll", "view")).toBe(false);
		expect(pc.word()).toBe(0);
		expect(save).not.toHaveBeenCalled();
	});

	it("notifies subscribers, also during a preview, and stops after unsubscribe", () => {
		const { pc } = make();
		const cb = vi.fn();
		const off = pc.subscribe(cb);
		pc.navigate(12, "scroll", "view");
		pc.take("preview");
		pc.navigate(70, "jump", "preview");
		off();
		pc.endPreview();
		pc.navigate(13, "scroll", "view");
		expect(cb.mock.calls).toEqual([
			[12, "scroll"],
			[70, "jump"],
		]);
	});
});
