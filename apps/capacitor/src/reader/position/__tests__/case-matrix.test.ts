// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushOpenPositions } from "../../../services/position-flush";
import { createPositionController, OWNER_SAVE_MS } from "../controller";
import { MAX_IDLE_LIVE_MS } from "../intent";
import { fakeClock, fakeView, settleLeftovers, testWriter, tick } from "./fakes";

/**
 * The unit rows of docs/reader-position-design/part-3.md §17, one named test
 * each, titled by the row id. case-matrix-coverage.test.ts checks that every
 * row id is covered here, elsewhere, or by a named lane.
 */
afterEach(settleLeftovers);

const READING_STEP_MS = 45_000;

const setup = (word = 100, wordCount = 100_000) => {
	const clock = fakeClock();
	const onStale = vi.fn();
	const { writer, writes, timers, handedOff } = testWriter({
		persistedWord: word,
		now: clock.now,
		onStale,
	});
	const controller = createPositionController({ word, wordCount, writer, now: clock.now });
	const { view, state } = fakeView();
	const listener = vi.fn();
	controller.subscribe(listener);
	const detach = controller.attach(view);
	const scrollTo = (top: number) => {
		controller.wheel();
		state.scrollTop = top;
		controller.scroll();
		controller.scrollEnd(top);
	};
	const scrollToWord = (to: number) => scrollTo(to * state.lineHeight);
	const landed = async () => {
		await tick();
		await settleLeftovers();
		return writes.words();
	};
	/** Disposes with the writer's wait timer fired, as if a write never came back. */
	const disposeWedged = async () => {
		const done = controller.dispose();
		timers.fireNext();
		await done;
	};
	return {
		controller,
		writes,
		state,
		listener,
		clock,
		timers,
		handedOff,
		onStale,
		detach,
		scrollTo,
		scrollToWord,
		landed,
		disposeWedged,
	};
};

type Setup = ReturnType<typeof setup>;

const listen = (c: Setup) => {
	const moveVoice = vi.fn();
	return { voice: c.controller.voice(moveVoice), moveVoice };
};

describe("§17 lifecycle", () => {
	it("L6b: a mount hidden and shown again re-attaches at the kept word; the hidden mount's detach is ignored", () => {
		const c = setup();
		c.detach();
		const shown = fakeView();
		c.controller.attach(shown.view);
		expect(shown.state.scrollTop).toBe(2000);
		c.detach();
		shown.state.lineHeight = 30;
		c.controller.relayout();
		expect(shown.state.scrollTop).toBe(3000);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("L11: a write that never comes back is handed to the pending entry once, on dispose", async () => {
		const c = setup();
		c.scrollToWord(120);
		await c.disposeWedged();
		expect(c.writes.words()).toEqual([120]);
		expect(c.handedOff).toEqual([120]);
	});

	it("L11b: A in flight, B queued, A lands, B never comes back: B is recovered", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(150);
		c.writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(c.writes.words()).toEqual([120, 150]);
		await c.disposeWedged();
		expect(c.handedOff).toEqual([150]);
	});

	it("L11d: closed within write latency after two commits: the second is what the next open seeds", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(150);
		await c.disposeWedged();
		expect(c.writes.words()).toEqual([120]);
		expect(c.handedOff).toEqual([150]);
	});

	it("L11e: ABA: A landed, B in flight, back to A: A is written again after B", async () => {
		const c = setup();
		c.scrollToWord(120);
		await c.landed();
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(150);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(120);
		expect(await c.landed()).toEqual([120, 150, 120]);
	});

	it("L11f: a queued save read before a newer row that won is dropped; the row stands", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.clock.advance(1000);
		c.scrollToWord(150);
		const row = { wordPosition: 500, updatedAt: 12_000 };
		c.writes.calls[0].settle({ kind: "stale", row });
		await tick();
		expect(c.writes.words()).toEqual([120]);
		expect(c.onStale).toHaveBeenCalledWith(row);
		await c.controller.dispose();
		expect(c.handedOff).toEqual([]);
	});

	it("L11g: a queued save read after the newer row is still written, over it", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.clock.advance(3000);
		c.scrollToWord(150);
		c.writes.calls[0].settle({ kind: "stale", row: { wordPosition: 500, updatedAt: 12_000 } });
		await tick();
		expect(c.writes.words()).toEqual([120, 150]);
		expect(c.writes.calls[1].input.baseRev).toBe(12_000);
		expect(c.onStale).not.toHaveBeenCalled();
	});

	it("L16b: behind a wedged write a new commit starts no second write and is handed on for the restart", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(150);
		await tick();
		expect(c.writes.calls).toHaveLength(1);
		await c.disposeWedged();
		expect(c.handedOff).toEqual([150]);
	});
});

describe("§17 mode switches", () => {
	it("M6: an RSVP report after exit is dropped", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(150);
		rsvp.exit();
		rsvp.word(400);
		rsvp.jump(500);
		rsvp.pause();
		expect(c.controller.word()).toBe(150);
		expect(await c.landed()).toEqual([150]);
	});

	it("M7: RSVP or Listen entered while browsing releases browse and saves the browsed spot", async () => {
		const r = setup();
		r.controller.jump(800);
		r.controller.rsvp();
		expect(r.controller.browseAnchor()).toBeNull();
		expect(await r.landed()).toEqual([800]);

		const v = setup();
		v.controller.jump(800);
		listen(v);
		expect(v.controller.browseAnchor()).toBeNull();
		expect(await v.landed()).toEqual([800]);
	});

	it("M9: a scroll settled before Listen stays saved, and a scroll after stop saves under the view", async () => {
		const c = setup();
		c.scrollToWord(120);
		const { voice } = listen(c);
		voice.spoken(130);
		voice.stop();
		expect(await c.landed()).toEqual([120, 130]);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(200);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(await c.landed()).toEqual([120, 130, 200]);
	});

	it("M10: once RSVP exits or the voice stops, the view's moves are saved again", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		c.scrollToWord(150);
		rsvp.exit();
		c.scrollToWord(160);
		const { voice } = listen(c);
		voice.stop();
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(180);
		expect(await c.landed()).toEqual([160, 180]);
	});
});

describe("§17 intent inputs", () => {
	it("I2i: a finger resting over 3 s mid-drag, then dragging on, is one window that saves at rest", async () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.clock.advance(MAX_IDLE_LIVE_MS + 1000);
		c.state.scrollTop = 2600;
		c.controller.scroll();
		c.controller.release();
		c.controller.scroll();
		c.controller.scrollEnd(2600);
		expect(await c.landed()).toEqual([130]);
	});

	it("I2m: a stuck press (missed touchend) still saves: a scroll end past MAX_IDLE_LIVE_MS is a checkpoint", async () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.controller.scrollEnd(2400);
		expect(c.writes.calls).toHaveLength(0);
		c.clock.advance(MAX_IDLE_LIVE_MS);
		c.scrollTo(2600);
		c.clock.advance(1000);
		c.scrollTo(2800);
		expect(await c.landed()).toEqual([130, 140]);
	});

	it("I6c: a jump while pressed cancels the window; the drag that goes on is the user's again and saves", async () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.controller.navigate(500, "jump");
		expect(c.state.scrollTop).toBe(10_000);
		c.controller.scroll();
		c.controller.scrollEnd(10_000);
		c.state.scrollTop = 10_200;
		c.controller.scroll();
		c.controller.release();
		c.controller.scroll();
		c.controller.scrollEnd(10_200);
		expect(await c.landed()).toEqual([500, 510]);
	});

	it("I6c: the jump's own scroll under a held or stuck press is not the user's and saves nothing", async () => {
		const c = setup();
		c.controller.press();
		c.clock.advance(5000);
		c.controller.navigate(505, "jump");
		const target = c.state.scrollTop;
		c.controller.scroll();
		c.controller.scrollEnd(target);
		c.controller.release();
		expect(await c.landed()).toEqual([505]);
		expect(c.controller.word()).toBe(505);
	});

	it("I12b: a move too fast to be reading holds the word from before the move", async () => {
		const c = setup();
		c.scrollToWord(1200);
		c.scrollToWord(2300);
		expect(c.controller.browseAnchor()).toEqual({ word: 100, offsetPx: 0 });
		expect(c.controller.word()).toBe(100);
	});

	it("I12c: after the automatic hold, the row holds the anchor and Back shows it", async () => {
		const c = setup();
		c.scrollToWord(1200);
		c.scrollToWord(2300);
		c.controller.back();
		expect(c.state.scrollTop).toBe(2000);
		expect((await c.landed()).at(-1)).toBe(100);
		expect(c.controller.browseAnchor()).toBeNull();
	});

	it("I13: ten scroll bursts in 2 s with taps between save the last intent, in order", async () => {
		const c = setup();
		for (let i = 1; i <= 10; i++) {
			c.clock.advance(200);
			c.scrollToWord(100 + i * 10);
			c.controller.press();
			c.controller.release();
		}
		expect(c.controller.browseAnchor()).toBeNull();
		const words = await c.landed();
		expect(words.at(-1)).toBe(200);
		expect(words).toEqual([...words].sort((a, b) => a - b));
	});

	it("I14b: stopped while detached: browse anchored at the spoken word, which is saved", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		voice.stop();
		expect(c.controller.browseAnchor()?.word).toBe(150);
		expect(await c.landed()).toEqual([150]);
	});

	it("I14e: paused while detached, the spoken word is held and saved; resume goes on from it", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		voice.pause();
		c.scrollToWord(450);
		expect(c.controller.word()).toBe(150);
		expect(voice.resume()).toBe(150);
		expect(await c.landed()).toEqual([150]);
	});

	it("I14f: Back to the voice makes the spoken word the position; the browsed word is never saved", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		c.controller.back();
		expect(c.controller.word()).toBe(150);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(await c.landed()).toEqual([150]);
	});

	it("I14g: a spoken word while detached moves the held word and is saved on the cadence", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		c.clock.advance(OWNER_SAVE_MS);
		voice.spoken(170);
		expect(c.controller.browseAnchor()?.word).toBe(170);
		expect(c.state.scrollTop).toBe(8000);
		expect(await c.landed()).toEqual([150, 170]);
	});

	it("I20: a user scroll while speaking detaches: browse held at the voice, which goes on following", () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		expect(c.controller.browseAnchor()?.word).toBe(150);
		voice.spoken(151);
		expect(c.controller.browseAnchor()?.word).toBe(151);
		expect(c.controller.kept().word).toBe(400);
	});

	it("I22: spoken words during a live session are noted at once and saved on the cadence", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		voice.spoken(151);
		expect(c.listener).toHaveBeenLastCalledWith(151, "read-aloud");
		c.clock.advance(OWNER_SAVE_MS);
		voice.spoken(152);
		expect(await c.landed()).toEqual([150, 152]);
	});

	it("I24: RSVP exit while playing saves the last RSVP word", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(150);
		rsvp.word(151);
		rsvp.word(152);
		rsvp.exit();
		expect(await c.landed()).toEqual([150, 152]);
		expect(c.listener).toHaveBeenLastCalledWith(152, "rsvp");
	});

	it("I24: the RSVP word held back by the cadence reaches the shared flush (103.6 low)", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(150);
		rsvp.word(151);
		const flushed = flushOpenPositions(5000);
		await tick();
		await settleLeftovers();
		await flushed;
		expect(c.writes.words()).toEqual([150, 151]);
	});

	it("I25: after a deliberate move while paused, the voice restarts at the reader's word", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		voice.pause();
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(300);
		expect(voice.resume()).toBe(300);
		expect(await c.landed()).toEqual([150, 300]);
	});
});

describe("§17 non-intent", () => {
	it("N1b: a settings change during a live window saves the window's rest once, then re-aims at it", async () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(2400);
		c.controller.release();
		c.controller.scroll();
		c.controller.scrollEnd(2400);
		expect(c.controller.word()).toBe(80);
		c.state.lineHeight = 20;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(1600);
		c.controller.scroll();
		c.controller.scrollEnd(1600);
		expect(await c.landed()).toEqual([80]);
	});

	it("N13c: a saved word past the book's end is clamped and not written", async () => {
		const c = setup(5000, 1000);
		expect(c.controller.word()).toBe(999);
		c.controller.relayout();
		expect(await c.landed()).toEqual([]);
	});

	it("N20: a relayout and scrolls nobody asked for never save", async () => {
		const c = setup();
		c.state.lineHeight = 30;
		c.controller.relayout();
		c.controller.scroll();
		c.controller.scrollEnd(3000);
		c.state.scrollTop = 3300;
		c.controller.scroll();
		c.controller.scrollEnd(3300);
		expect(c.controller.word()).toBe(100);
		expect(await c.landed()).toEqual([]);
	});
});
