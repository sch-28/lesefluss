// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPositionController } from "../controller";
import { fakeView, settleLeftovers, testWriter, tick } from "./fakes";

afterEach(settleLeftovers);

const setup = (word = 100) => {
	const { writer, writes } = testWriter({ persistedWord: word });
	const controller = createPositionController({ word, wordCount: 1000, writer });
	const { view, state } = fakeView();
	const listener = vi.fn();
	controller.subscribe(listener);
	controller.attach(view);
	return { controller, writes, view, state, listener };
};

const userScroll = (c: ReturnType<typeof setup>, toTop: number) => {
	c.controller.wheel();
	c.state.scrollTop = toTop;
	c.controller.scroll();
	c.controller.scrollEnd(toTop);
};

describe("position controller: relayout (ac-1)", () => {
	it("shows the kept word on attach without saving", () => {
		const { state, writes } = setup();
		expect(state.scrollTop).toBe(2000);
		expect(writes.calls).toHaveLength(0);
	});

	it("re-seeks the kept word after a relayout without input, and saves nothing", () => {
		const c = setup();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(3000);
		c.controller.scroll();
		c.controller.scrollEnd(3000);
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
		expect(c.listener).not.toHaveBeenCalled();
	});

	it("keeps the line's pixel offset, not only the word", () => {
		const c = setup();
		userScroll(c, 2010);
		expect(c.controller.kept()).toEqual({ word: 101, offsetPx: 10 });
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.view.offsetOf(101)).toBe(10);
	});

	it("does not scroll when the relayout left the kept word where it was", () => {
		const c = setup();
		const seeks = c.state.seeks;
		c.controller.relayout();
		expect(c.state.seeks).toBe(seeks);
	});

	it("never re-aims under a finger; the deferred re-aim runs after a tap that moved nothing", () => {
		const c = setup();
		c.controller.press();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(2000);
		c.controller.release();
		expect(c.state.scrollTop).toBe(3000);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("never re-aims during a fling; the user's own stop decides the word", () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2100;
		c.controller.scroll();
		c.controller.release();
		c.state.lineHeight = 30;
		c.controller.relayout();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		expect(c.state.scrollTop).toBe(2400);
		c.controller.scrollEnd(2400);
		expect(c.controller.word()).toBe(80);
		expect(c.writes.words()).toEqual([80]);
	});

	it("a wheel scroll whose relayout came before its first scroll event is still saved (must-fix 2)", () => {
		const c = setup();
		c.controller.wheel();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(3000);
		c.controller.scroll();
		c.controller.scrollEnd(3000);
		c.state.scrollTop = 3300;
		c.controller.scroll();
		c.controller.scrollEnd(3300);
		expect(c.controller.word()).toBe(110);
		expect(c.writes.words()).toEqual([110]);
	});

	it("a key scroll merged with the relayout's re-aim into one scroll end is still saved (must-fix 2)", () => {
		const c = setup();
		c.controller.key();
		c.state.lineHeight = 30;
		c.controller.relayout();
		c.state.scrollTop = 3600;
		c.controller.scroll();
		c.controller.scrollEnd(3600);
		expect(c.writes.words()).toEqual([120]);
	});

	it("ignores a detach from an earlier mount", () => {
		const c = setup();
		const second = fakeView();
		const detachFirst = c.controller.attach(fakeView().view);
		c.controller.attach(second.view);
		detachFirst();
		second.state.lineHeight = 40;
		c.controller.relayout();
		expect(second.state.scrollTop).toBe(4000);
	});
});

describe("position controller: navigation", () => {
	it("saves the word a user scroll settles on", () => {
		const c = setup();
		userScroll(c, 2400);
		expect(c.writes.words()).toEqual([120]);
		expect(c.listener).toHaveBeenCalledWith(120, "settle");
	});

	it("a jump saves and shows its word; its own scroll end saves nothing more", () => {
		const c = setup();
		c.controller.navigate(500, "jump");
		expect(c.state.scrollTop).toBe(10_000);
		c.controller.scroll();
		c.controller.scrollEnd(10_000);
		expect(c.writes.words()).toEqual([500]);
	});

	it("clamps a jump past the end to the last word", () => {
		const c = setup();
		c.controller.navigate(5000, "jump");
		expect(c.controller.word()).toBe(999);
	});

	it("a user scroll after a jump whose scroll end never came still saves (ac-3)", async () => {
		const c = setup();
		c.controller.navigate(500, "jump");
		userScroll(c, 10_200);
		expect(c.listener).toHaveBeenLastCalledWith(510, "settle");
		c.writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(c.writes.words()).toEqual([500, 510]);
	});

	it("a page turn saves the new page's first word", () => {
		const c = setup();
		c.state.scrollTop = 2600;
		c.controller.turn();
		expect(c.listener).toHaveBeenCalledWith(130, "settle");
		expect(c.writes.words()).toEqual([130]);
	});

	it("a turn that lands on the kept word saves nothing", () => {
		const c = setup();
		c.controller.turn();
		expect(c.writes.calls).toHaveLength(0);
	});
});
