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
	const { writer, writes, timers, handedOff, keptQueued } = testWriter({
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
		keptQueued,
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

	it("L6, L9: closed or flushed mid-gesture, the scroll so far is the reader's and is saved word-precise, once", async () => {
		const closed = setup();
		closed.controller.press();
		closed.state.scrollTop = 2410;
		closed.controller.scroll();
		void closed.controller.dispose();
		expect(closed.writes.words()).toEqual([121]);

		const flushed = setup();
		flushed.controller.wheel();
		flushed.state.scrollTop = 2400;
		flushed.controller.scroll();
		void flushed.controller.flush();
		void flushed.controller.flush();
		expect(await flushed.landed()).toEqual([120]);
	});

	it("L6, N20: a resting finger at a flush, an unmount or dispose scrolled nothing: a relayout's shift under it is not saved", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.controller.press();
		c.controller.relayout();
		c.state.scrollTop = 3000;
		void c.controller.flush();
		c.detach();
		void c.controller.dispose();
		expect(c.controller.word()).toBe(120);
		expect(await c.landed()).toEqual([120]);
	});

	it("M8: a view swap mid-fling saves the old view's scroll, and the new view shows that word", async () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2200;
		c.controller.scroll();
		c.controller.release();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.detach();
		const swapped = fakeView(30);
		c.controller.attach(swapped.view);
		expect(swapped.state.scrollTop).toBe(3600);
		expect(await c.landed()).toEqual([120]);
	});

	it("M8, I16: after a mid-fling swap to a view that scrolls nothing, as page mode's, a device move, a relayout and a flush save no page start", async () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2200;
		c.controller.scroll();
		c.controller.release();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.detach();
		const paged = fakeView();
		paged.state.scrollTop = 2400;
		c.controller.attach({ ...paged.view, seek: () => null });
		c.controller.adopt(125);
		paged.state.lineHeight = 30;
		c.controller.relayout();
		c.clock.advance(READING_STEP_MS);
		void c.controller.flush();
		expect(c.controller.word()).toBe(125);
		expect(await c.landed()).toEqual([120, 125]);
	});

	it("M4: a pagination toggle after a scroll shows the saved word in the new layout and writes nothing more", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.detach();
		const paged = fakeView(25);
		c.controller.attach(paged.view);
		expect(paged.state.scrollTop).toBe(3000);
		expect(c.controller.word()).toBe(120);
		expect(await c.landed()).toEqual([120]);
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

	it("L11h: a save queued behind a stalled write reaches the pending entry at once, before any dispose", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(150);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(170);
		expect(c.writes.words()).toEqual([120]);
		expect(c.keptQueued, "a kill now still finds the newest word").toEqual([150, 170]);
		expect(c.handedOff).toEqual([]);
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
	it("M1: scroll, RSVP, scroll: RSVP starts at the scrolled word and hands back its last word", async () => {
		const c = setup();
		c.scrollToWord(120);
		const rsvp = c.controller.rsvp();
		expect(c.controller.word()).toBe(120);
		c.clock.advance(OWNER_SAVE_MS);
		rsvp.word(130);
		rsvp.exit();
		expect(c.state.scrollTop).toBe(2600);
		expect(await c.landed()).toEqual([120, 130]);
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(140);
		expect(await c.landed()).toEqual([120, 130, 140]);
	});

	it("M3: RSVP turned on before the first settle starts at the seed word and writes nothing", async () => {
		const c = setup(4_200);
		const rsvp = c.controller.rsvp();
		expect(c.controller.word()).toBe(4_200);
		rsvp.pause();
		rsvp.exit();
		expect(await c.landed()).toEqual([]);
	});

	it("I15: RSVP play, step and pause each save; a repeated pause writes nothing", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(110);
		rsvp.word(111);
		expect(await c.landed()).toEqual([110]);
		rsvp.jump(140);
		expect(await c.landed()).toEqual([110, 140]);
		rsvp.word(141);
		rsvp.pause();
		expect(await c.landed()).toEqual([110, 140, 141]);
		rsvp.pause();
		expect(await c.landed()).toEqual([110, 140, 141]);
	});

	it("I14c: a tap while listening moves the voice there and is saved before a quick leave", async () => {
		const c = setup();
		const { voice, moveVoice } = listen(c);
		voice.spoken(110);
		c.controller.tapWord(300);
		void c.controller.dispose();
		expect(moveVoice).toHaveBeenCalledWith(300);
		expect(await c.landed()).toEqual([110, 300]);
	});

	it("I19: with read aloud paused, the reader's own scroll is saved under the view", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(110);
		voice.pause();
		c.clock.advance(READING_STEP_MS);
		c.scrollToWord(200);
		expect((await c.landed()).at(-1)).toBe(200);
	});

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
	it("I5: a word tap saves the tapped word and keeps its line where it is, no scroll", async () => {
		const c = setup();
		const seeks = c.state.seeks;
		c.controller.tapWord(130);
		expect(c.state.scrollTop).toBe(2000);
		expect(c.state.seeks).toBe(seeks);
		expect(c.controller.kept()).toEqual({ word: 130, offsetPx: 600 });
		expect(await c.landed()).toEqual([130]);
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(130 * 30 - 600);
	});

	it("I5b: a word tap while browsing saves nothing and keeps Back; Read from here saves the tapped word", async () => {
		const c = setup();
		c.controller.jump(500);
		const seeks = c.state.seeks;
		c.controller.tapWord(520);
		expect(c.state.seeks, "the tap scrolls nothing").toBe(seeks);
		expect(c.controller.browseAnchor()?.word).toBe(100);
		expect(c.controller.kept().word).toBe(520);
		expect(await c.landed()).toEqual([]);
		c.controller.back();
		expect(c.controller.word()).toBe(100);
		expect(c.state.scrollTop).toBe(2000);
		c.controller.jump(500);
		c.controller.tapWord(530);
		c.controller.readFromHere();
		expect(await c.landed()).toEqual([530]);
	});

	it("I6d: a jump that lands below the browse strip keeps the jump's word: a relayout, a rest and Read from here never take the word under the strip", async () => {
		const c = setup();
		c.detach();
		const STRIP = 24;
		const under = fakeView();
		c.controller.attach({
			...under.view,
			seek: (kept) =>
				under.view.seek(
					kept.opening && c.controller.browseAnchor()
						? { ...kept, offsetPx: kept.offsetPx + STRIP }
						: kept,
				),
		});
		c.controller.jump(500);
		expect(under.state.scrollTop).toBe(500 * 20 - STRIP);
		expect(under.view.sample()?.word, "the word at rest lies under the strip").toBe(499);
		const seeks = under.state.seeks;
		c.controller.relayout();
		c.controller.rested();
		expect(under.state.seeks, "the re-aim lands where the jump did").toBe(seeks);
		expect(c.controller.kept()).toEqual({ word: 500, offsetPx: 0, opening: true });
		expect(await c.landed(), "a jump saves nothing").toEqual([]);
		c.controller.readFromHere();
		expect(await c.landed()).toEqual([500]);
		c.controller.jump(800);
		c.controller.back();
		expect(under.state.scrollTop, "Back shows the saved word at the very top").toBe(500 * 20);
	});

	it("I2o: a view swap with a finger down drops the press: the new view's next scroll at rest saves", async () => {
		const c = setup();
		c.controller.press();
		c.detach();
		const swapped = fakeView();
		c.controller.attach(swapped.view);
		expect(c.controller.inGesture()).toBe(false);
		c.controller.wheel();
		swapped.state.scrollTop = 2400;
		c.controller.scroll();
		c.controller.scrollEnd(2400);
		expect(await c.landed()).toEqual([120]);
	});

	it("I2o: a view mounted over one still attached drops the old view's press; the old view's late detach changes nothing", async () => {
		const c = setup();
		c.controller.press();
		const swapped = fakeView();
		c.controller.attach(swapped.view);
		expect(c.controller.inGesture()).toBe(false);
		c.detach();
		c.controller.wheel();
		swapped.state.scrollTop = 2400;
		c.controller.scroll();
		c.controller.scrollEnd(2400);
		expect(await c.landed()).toEqual([120]);
	});

	it("I12: browse, Back and Read from here hold the word precisely: Back saves nothing, Read from here saves the browsed word", async () => {
		const c = setup();
		c.controller.jump(500);
		expect(c.controller.browseAnchor()?.word).toBe(100);
		c.controller.back();
		expect(c.state.scrollTop).toBe(2000);
		expect(c.controller.word()).toBe(100);
		c.controller.jump(500);
		c.controller.readFromHere();
		expect(c.controller.word()).toBe(500);
		expect(await c.landed()).toEqual([500]);
	});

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

	it("I12d: a minute of reading-paced settles at a browsed spot saves it, not sooner; a jump starts the minute again", async () => {
		const c = setup();
		const readFor59s = (start: number) => {
			for (const [i, gap] of [15_000, 15_000, 15_000, 14_000].entries()) {
				c.scrollToWord(start + i * 10);
				c.clock.advance(gap);
			}
			c.scrollToWord(start + 40);
		};
		c.controller.jump(500);
		readFor59s(510);
		expect(c.controller.browseAnchor()?.word, "59 s of reading holds the anchor").toBe(100);
		c.controller.jump(5000);
		c.clock.advance(1_000);
		readFor59s(5010);
		expect(c.controller.browseAnchor()?.word, "the jump started the minute again").toBe(100);
		c.clock.advance(1_000);
		c.scrollToWord(5060);
		expect(c.controller.browseAnchor()).toBeNull();
		expect((await c.landed()).at(-1)).toBe(5060);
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

	describe("I14: read aloud follows, detaches and listens from here (§10.3)", () => {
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

		it("I14: listen from here moves the voice to the browsed word and saves it", async () => {
			const c = setup();
			const { voice, moveVoice } = listen(c);
			voice.spoken(150);
			c.scrollToWord(400);
			c.controller.readFromHere();
			expect(moveVoice).toHaveBeenLastCalledWith(400);
			expect(c.controller.browseAnchor()).toBeNull();
			expect(await c.landed()).toEqual([150, 400]);
		});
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

describe("§17 auto-scroll and jump history (LESE-290)", () => {
	it("I26: auto-scroll saves on its cadence, its scroll ends are no verdicts, and a touch stops it at the word at rest", async () => {
		const c = setup();
		const auto = c.controller.autoScroll();
		if (!auto) throw new Error("the view owns the position");
		c.state.scrollTop = 2400;
		c.controller.scroll();
		auto.moved();
		c.state.scrollTop = 2600;
		c.controller.scroll();
		auto.moved();
		c.controller.scrollEnd(2600);
		expect(c.controller.playback(), "sync keeps a running auto-scroll's place").toBe("auto");
		c.state.scrollTop = 2620;
		c.controller.press();
		expect(auto.isCurrent()).toBe(false);
		expect(c.controller.playback()).toBeNull();
		c.controller.release();
		expect(c.controller.browseAnchor()).toBeNull();
		expect(c.listener.mock.calls.map(([, source]) => source)).toEqual([
			"auto-scroll",
			"auto-scroll",
			"auto-scroll",
		]);
		expect(await c.landed()).toEqual([120, 131]);
	});

	it("I26: a run too fast to be reading never browses; Pause, a wheel or a jump saves the word at rest", async () => {
		const c = setup();
		const auto = c.controller.autoScroll();
		auto?.moved();
		c.state.scrollTop = 100_000;
		c.controller.scroll();
		c.controller.scrollEnd(100_000);
		auto?.stop();
		expect(c.controller.browseAnchor()).toBeNull();
		expect(c.controller.word()).toBe(5000);
		expect(await c.landed()).toEqual([5000]);
		c.clock.advance(OWNER_SAVE_MS);
		c.controller.autoScroll();
		c.state.scrollTop = 100_200;
		c.controller.wheel();
		expect(c.controller.word()).toBe(5010);
		expect(await c.landed()).toEqual([5000, 5010]);
		c.controller.autoScroll();
		c.state.scrollTop = 100_400;
		c.controller.jump(9000);
		expect(c.controller.browseAnchor()?.word).toBe(5020);
		expect(await c.landed()).toEqual([5000, 5010, 5020]);
	});

	it("I26: started while browsing it reads from the browsed spot; it never starts while RSVP or the voice holds the position", async () => {
		const c = setup();
		c.controller.jump(500);
		const first = c.controller.autoScroll();
		expect(first?.isCurrent()).toBe(true);
		expect(c.controller.browseAnchor()).toBeNull();
		first?.stop();
		expect(c.controller.word()).toBe(500);
		const auto = c.controller.autoScroll();
		const rsvp = c.controller.rsvp();
		expect(auto?.isCurrent()).toBe(false);
		expect(c.controller.autoScroll()).toBeNull();
		rsvp.exit();
		listen(c);
		expect(c.controller.autoScroll()).toBeNull();
		expect(await c.landed()).toEqual([500]);
	});

	it("I26: a view swap mid-run ends it at the old view's word at rest, never at the new view's first word", async () => {
		const c = setup();
		const auto = c.controller.autoScroll();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		const swapped = fakeView(30);
		c.controller.attach(swapped.view);
		expect(auto?.isCurrent()).toBe(false);
		expect(swapped.state.scrollTop).toBe(3600);
		expect(await c.landed()).toEqual([120]);
	});

	it("I27: steps back and on through several jumps show each spot before its jump, saving nothing; Read here saves the stepped spot", async () => {
		const c = setup();
		c.controller.jump(500);
		c.scrollTo(10_407);
		c.controller.jump(900);
		c.controller.jump(1500);
		expect(c.controller.jumpSteps()).toEqual({ earlier: 3, later: 0 });
		c.controller.stepJump(-1);
		expect(c.state.scrollTop).toBe(18_000);
		c.controller.stepJump(-1);
		expect(c.state.scrollTop).toBe(10_420);
		expect(c.controller.jumpSteps()).toEqual({ earlier: 1, later: 2 });
		c.controller.stepJump(1);
		expect(c.state.scrollTop).toBe(18_000);
		c.controller.jump(2000);
		expect(c.controller.jumpSteps()).toEqual({ earlier: 3, later: 0 });
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
		c.controller.stepJump(-1);
		c.controller.readFromHere();
		expect(c.controller.jumpSteps()).toEqual({ earlier: 0, later: 0 });
		expect(await c.landed()).toEqual([900]);
	});

	it("I27: a search hit's ▲/▼ jumps add no steps; a jump from the list still does (LESE-416.1, D3)", async () => {
		const c = setup();
		c.controller.jump(500);
		c.controller.unrecorded(() => c.controller.jump(900));
		c.controller.unrecorded(() => c.controller.jump(1500));
		expect(c.controller.jumpSteps()).toEqual({ earlier: 1, later: 0 });
		c.controller.jump(2000);
		expect(c.controller.jumpSteps()).toEqual({ earlier: 2, later: 0 });
		c.controller.stepJump(-1);
		expect(c.controller.kept().word, "back to the last ▲/▼ hit shown").toBe(1500);
		expect(await c.landed()).toEqual([]);
	});

	it("I27: a ▲/▼ jump that throws leaves later jumps recorded", () => {
		const c = setup();
		c.controller.jump(500);
		expect(() =>
			c.controller.unrecorded(() => {
				throw new Error("view gone");
			}),
		).toThrow("view gone");
		c.controller.jump(900);
		expect(c.controller.jumpSteps()).toEqual({ earlier: 2, later: 0 });
	});

	it("I27: stepping back to the first spot keeps browsing; Back returns to the saved place and clears the steps", async () => {
		const c = setup();
		const changed = vi.fn();
		c.controller.onJumpSteps(changed);
		c.controller.jump(500);
		c.controller.jump(900);
		c.controller.stepJump(-1);
		c.controller.stepJump(-1);
		expect(c.state.scrollTop).toBe(2000);
		expect(c.controller.browseAnchor()?.word).toBe(100);
		c.controller.stepJump(-1);
		expect(c.controller.jumpSteps()).toEqual({ earlier: 0, later: 2 });
		c.controller.back();
		expect(c.controller.jumpSteps()).toEqual({ earlier: 0, later: 0 });
		expect(changed).toHaveBeenCalledTimes(5);
		expect(await c.landed()).toEqual([]);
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
