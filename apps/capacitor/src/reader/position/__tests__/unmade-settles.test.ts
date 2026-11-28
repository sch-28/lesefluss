// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PositionView } from "../controller";
import { createPositionController } from "../controller";
import { TAIL_MS } from "../settle-tail";
import { fakeTimers, fakeView, settleLeftovers, testWriter } from "./fakes";

afterEach(settleLeftovers);

const setup = (word = 100, view = fakeView()) => {
	const timers = fakeTimers();
	const { writer, writes } = testWriter({ persistedWord: word });
	const controller = createPositionController({
		word,
		wordCount: 1000,
		writer,
		schedule: timers.schedule,
	});
	const listener = vi.fn();
	controller.subscribe(listener);
	controller.attach(view.view);
	return { controller, writes, timers, listener, ...view };
};

/** A book whose scroll top never passes `end.maxTop`; a clamp or the keyboard lowers it. */
const endOfBook = (end: { maxTop: number }) => {
	const base = fakeView();
	const view: PositionView = {
		...base.view,
		seek(kept) {
			const target = Math.min(end.maxTop, kept.word * base.state.lineHeight - kept.offsetPx);
			if (target === base.state.scrollTop) return null;
			base.state.scrollTop = target;
			return target;
		},
		atEnd: () => base.state.scrollTop >= end.maxTop,
	};
	return { view, state: base.state };
};

describe("settles the reader did not make save nothing (LESE-309)", () => {
	it("N23: at the end of the book, a scroll that leaves the saved word visible below the top word saves nothing", async () => {
		const end = { maxTop: 1700 };
		const c = setup(100, endOfBook(end));
		expect(c.state.scrollTop, "the saved word cannot reach the top").toBe(1700);
		c.controller.rested();
		c.controller.wheel();
		end.maxTop = 1600;
		c.state.scrollTop = 1600;
		c.controller.scroll();
		c.controller.scrollEnd(1600);
		c.timers.fireNext();
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("N23: a forward scroll to the end of the book saves the word it rests on", () => {
		const c = setup(100, endOfBook({ maxTop: 2500 }));
		c.controller.rested();
		c.controller.wheel();
		c.state.scrollTop = 2500;
		c.controller.scroll();
		c.controller.scrollEnd(2500);
		c.timers.fireNext();
		expect(c.writes.words()).toEqual([125]);
	});

	it("N23: away from the end, the same scroll saves the word it rests on", () => {
		const c = setup();
		c.controller.rested();
		c.controller.wheel();
		c.state.scrollTop = 1600;
		c.controller.scroll();
		c.controller.scrollEnd(1600);
		c.timers.fireNext();
		expect(c.writes.words()).toEqual([80]);
	});

	it("N24: a move and straight back within the scroll-end tail is one gesture that moved nothing", () => {
		const c = setup();
		c.controller.rested();
		c.controller.wheel();
		c.state.scrollTop = 2040;
		c.controller.scroll();
		c.controller.scrollEnd(2040);
		expect(c.timers.delays()).toEqual([TAIL_MS]);
		c.state.scrollTop = 2000;
		c.controller.scroll();
		c.controller.scrollEnd(2000);
		c.timers.fireNext();
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("N24: a 40 px move that stays saves the word it rests on once its tail ends", () => {
		const c = setup();
		c.controller.rested();
		c.controller.wheel();
		c.state.scrollTop = 2040;
		c.controller.scroll();
		c.controller.scrollEnd(2040);
		expect(c.writes.calls).toHaveLength(0);
		c.timers.fireNext();
		expect(c.writes.words()).toEqual([102]);
	});

	it("N23: a scroll the keyboard made by shrinking the view is not foreign and saves nothing", () => {
		const c = setup();
		c.controller.rested();
		c.state.height = 500;
		c.state.scrollTop = 6000;
		c.controller.scroll();
		c.controller.scrollEnd(6000);
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("N24: a leave inside the scroll-end tail saves the ended scroll at once", async () => {
		const c = setup();
		c.controller.rested();
		c.controller.wheel();
		c.state.scrollTop = 2040;
		c.controller.scroll();
		c.controller.scrollEnd(2040);
		void c.controller.flush();
		expect(c.writes.words()).toEqual([102]);
		expect(c.timers.delays(), "the tail is gone").not.toContain(TAIL_MS);
	});

	it("N25: playing, a scroll the reader did not make keeps the view on the voice and saves nothing of its own", () => {
		const c = setup();
		const voice = c.controller.voice(vi.fn());
		voice.spoken(150);
		c.controller.rested();
		c.state.scrollTop = 6000;
		c.controller.scroll();
		c.controller.scrollEnd(6000);
		expect(c.controller.browseAnchor(), "the view did not detach").toBeNull();
		expect(c.listener).not.toHaveBeenCalledWith(expect.anything(), "foreign-scroll");
		voice.spoken(151);
		expect(c.view.sample()?.word, "the next spoken word brings the view back").toBe(151);
	});

	it("N26: a device's position arriving while a turn slides in replaces the turn: only the device's word is saved", () => {
		const c = setup();
		c.state.scrollTop = 2800;
		c.controller.turn(200);
		expect(c.writes.calls, "the turn waits for its page").toHaveLength(0);
		c.controller.adopt(500);
		expect(c.timers.delays()).not.toContain(200);
		expect(c.writes.words()).toEqual([500]);
	});

	it("N26: a turn with nothing arriving saves its page once it has slid in", () => {
		const c = setup();
		c.state.scrollTop = 2800;
		c.controller.turn(200);
		c.timers.fireNext();
		expect(c.writes.words()).toEqual([140]);
	});

	it("N26: a relayout while a turn slides in keeps the page turned to, not the one before it", () => {
		const c = setup();
		c.state.scrollTop = 2800;
		c.controller.turn(200);
		c.state.scrollTop = 2400;
		c.controller.relayout();
		expect(c.writes.words(), "the turn saves its page at once").toEqual([140]);
		expect(c.view.sample()?.word, "the relaid view shows it").toBe(140);
		expect(c.timers.delays()).not.toContain(200);
	});

	it("N26: a turn while the voice plays settles before the next spoken word, which leaves the turned page", () => {
		const c = setup();
		const voice = c.controller.voice(vi.fn());
		voice.spoken(150);
		c.controller.rested();
		c.state.scrollTop = 3800;
		c.controller.turn(200);
		voice.spoken(151);
		expect(c.view.sample()?.word, "the turned page stays").toBe(190);
		expect(c.controller.browseAnchor()?.word, "the voice reads on behind the turn").toBe(151);
	});

	it("N10t: on RSVP's screen, a committed move (Go there) shows as RSVP's paused word and saves it", () => {
		const c = setup();
		const screen = { show: vi.fn(), isPlaying: () => false };
		c.controller.rsvp(screen);
		c.controller.navigate(400, "jump");
		expect(screen.show).toHaveBeenCalledWith(400);
		expect(c.controller.word()).toBe(400);
		expect(c.controller.isPlaying()).toBe(false);
		expect(c.writes.words()).toEqual([400]);
	});

	it("N10t: RSVP playing reports so, and without a screen a move on RSVP changes nothing", () => {
		const c = setup();
		let playing = true;
		c.controller.rsvp({ show: vi.fn(), isPlaying: () => playing });
		expect(c.controller.isPlaying()).toBe(true);
		playing = false;
		expect(c.controller.isPlaying()).toBe(false);
		c.controller.rsvp();
		c.controller.navigate(400, "jump");
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
	});
});
