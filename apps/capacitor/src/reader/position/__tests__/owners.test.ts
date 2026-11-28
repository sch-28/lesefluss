// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPositionController, OWNER_SAVE_MS } from "../controller";
import { fakeClock, fakeView, settleLeftovers, testWriter, tick } from "./fakes";

afterEach(settleLeftovers);

const READING_STEP_MS = 45_000;

const setup = (word = 100) => {
	const clock = fakeClock();
	const { writer, writes } = testWriter({ persistedWord: word, now: clock.now });
	const controller = createPositionController({
		word,
		wordCount: 100_000,
		writer,
		now: clock.now,
	});
	const { view, state } = fakeView();
	const listener = vi.fn();
	controller.subscribe(listener);
	controller.attach(view);
	const scrollTo = (top: number) => {
		controller.wheel();
		state.scrollTop = top;
		controller.scroll();
		controller.scrollEnd(top);
	};
	const scrollToWord = (word: number) => scrollTo(word * state.lineHeight);
	/** Reads on by eye at reading pace: four settles 45 s and 100 words apart. */
	const readOn = (from: number) => {
		for (let i = 1; i <= 4; i++) {
			clock.advance(READING_STEP_MS);
			scrollToWord(from + i * 100);
		}
	};
	const landed = async () => {
		await tick();
		await settleLeftovers();
		return writes.words();
	};
	return { controller, writes, state, listener, clock, scrollTo, scrollToWord, readOn, landed };
};

describe("owner: view (ac-1)", () => {
	it("moves the position on a user settle and a navigate, never on its own scroll end", async () => {
		const c = setup();
		c.scrollToWord(120);
		c.controller.navigate(400, "jump");
		c.controller.scroll();
		c.controller.scrollEnd(8000);
		expect(c.controller.word()).toBe(400);
		expect(await c.landed()).toEqual([120, 400]);
	});

	it("while RSVP owns the position, view input changes nothing", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.jump(300);
		c.scrollToWord(150);
		c.controller.tapWord(500);
		c.controller.jump(700);
		c.controller.readFromHere();
		c.controller.back();
		expect(c.controller.word()).toBe(300);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(await c.landed()).toEqual([300]);
	});
});

describe("owner: RSVP (ac-1, ac-4)", () => {
	it("saves its words on the cadence and a jump at once", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(101);
		c.clock.advance(500);
		rsvp.word(102);
		rsvp.word(103);
		expect(c.controller.word()).toBe(103);
		expect(await c.landed()).toEqual([101]);
		c.clock.advance(OWNER_SAVE_MS);
		rsvp.word(104);
		rsvp.jump(90);
		expect(await c.landed()).toEqual([101, 104, 90]);
	});

	it("pause saves the last word shown", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(101);
		rsvp.word(102);
		rsvp.pause();
		expect(await c.landed()).toEqual([101, 102]);
	});

	it("exit saves the last word and hands the position back to the view at it", async () => {
		const c = setup();
		const rsvp = c.controller.rsvp();
		rsvp.word(101);
		rsvp.word(140);
		rsvp.exit();
		expect(c.state.scrollTop).toBe(2800);
		expect(c.listener).toHaveBeenLastCalledWith(140, "rsvp");
		expect(c.writes.calls.at(-1)?.input.word).toBe(101);
		await c.landed();
		expect(c.writes.calls.map((call) => call.input.word)).toEqual([101, 140]);
		c.scrollToWord(160);
		expect(await c.landed()).toEqual([101, 140, 160]);
	});

	it("a handle whose turn is over changes nothing", async () => {
		const c = setup();
		const first = c.controller.rsvp();
		first.exit();
		first.word(500);
		first.jump(600);
		const second = c.controller.rsvp();
		const earlier = c.controller.rsvp();
		second.jump(700);
		earlier.jump(110);
		expect(c.controller.word()).toBe(110);
		expect(await c.landed()).toEqual([110]);
	});

	it("entering RSVP while browsing reads from the browsed spot", async () => {
		const c = setup();
		c.controller.jump(800);
		const rsvp = c.controller.rsvp();
		expect(c.controller.browseAnchor()).toBeNull();
		expect(c.controller.word()).toBe(800);
		rsvp.exit();
		expect(await c.landed()).toEqual([800]);
	});
});

describe("owner: voice (ac-1, ac-4)", () => {
	const listen = (c: ReturnType<typeof setup>) => {
		const moveVoice = vi.fn();
		return { voice: c.controller.voice(moveVoice), moveVoice };
	};

	it("saves spoken words on the cadence and follows them; a follow scroll is not navigation", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		expect(c.state.scrollTop).toBe(3000);
		c.controller.scroll();
		c.controller.scrollEnd(3000);
		voice.spoken(151);
		c.clock.advance(OWNER_SAVE_MS);
		voice.spoken(152);
		expect(await c.landed()).toEqual([150, 152]);
	});

	it("a user scroll while speaking detaches the view instead of moving the position", async () => {
		const c = setup();
		const { voice, moveVoice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		expect(c.controller.word()).toBe(150);
		expect(c.controller.browseAnchor()).toEqual({ word: 150, offsetPx: 0 });
		c.clock.advance(OWNER_SAVE_MS);
		voice.spoken(151);
		expect(c.state.scrollTop).toBe(8000);
		c.controller.back();
		expect(c.state.scrollTop).toBe(3020);
		expect(moveVoice).not.toHaveBeenCalled();
		voice.spoken(152);
		expect(c.state.scrollTop).toBe(3040);
		expect(await c.landed()).toEqual([150, 151]);
	});

	it("Read from here while detached moves the voice to the view's word and saves it", async () => {
		const c = setup();
		const { voice, moveVoice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		c.controller.readFromHere();
		expect(moveVoice).toHaveBeenCalledWith(400);
		expect(c.controller.word()).toBe(400);
		expect(await c.landed()).toEqual([150, 400]);
	});

	it("a jump while speaking moves the voice there and saves it", async () => {
		const c = setup();
		const { voice, moveVoice } = listen(c);
		voice.spoken(150);
		c.controller.jump(900);
		expect(moveVoice).toHaveBeenCalledWith(900);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(await c.landed()).toEqual([150, 900]);
	});

	it("pause saves the last spoken word; the reader's own moves then save and the voice resumes there", async () => {
		const c = setup();
		const { voice, moveVoice } = listen(c);
		voice.spoken(150);
		voice.spoken(151);
		voice.pause();
		expect(await c.landed()).toEqual([150, 151]);
		voice.spoken(170);
		c.scrollToWord(300);
		c.controller.jump(600);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(moveVoice).not.toHaveBeenCalled();
		expect(voice.resume()).toBe(600);
		expect(await c.landed()).toEqual([150, 151, 300, 600]);
	});

	it("paused while detached, it keeps the spoken word and resumes from it", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		voice.pause();
		c.scrollToWord(450);
		expect(voice.resume()).toBe(150);
		expect(await c.landed()).toEqual([150]);
	});

	it("paused while detached, reading on by eye takes the browse over and the voice resumes there", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		voice.pause();
		c.readOn(400);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(voice.resume()).toBe(800);
		expect(await c.landed()).toEqual([150, 800]);
	});

	it("stopped while detached, it leaves browse anchored at the spoken word, saved", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		c.clock.advance(OWNER_SAVE_MS - 1);
		voice.spoken(160);
		voice.stop();
		voice.spoken(170);
		expect(c.controller.browseAnchor()).toEqual({ word: 160, offsetPx: 0 });
		c.controller.back();
		expect(c.state.scrollTop).toBe(3200);
		expect(await c.landed()).toEqual([150, 160]);
	});

	it("with Follow the voice off, the view stays, the spoken word is saved and Back to voice shows it (LESE-302.2)", async () => {
		const c = setup();
		let follows = false;
		const voice = c.controller.voice(vi.fn(), () => follows);
		voice.spoken(150);
		expect(c.state.scrollTop, "the view stays where the user left it").toBe(2000);
		expect(c.controller.word()).toBe(150);
		c.clock.advance(OWNER_SAVE_MS);
		voice.spoken(160);
		expect(c.state.scrollTop).toBe(2000);
		c.controller.back();
		expect(c.state.scrollTop, "Back to voice shows the spoken word").toBe(3200);
		voice.spoken(161);
		expect(c.state.scrollTop, "and the view stays there while the voice reads on").toBe(3200);
		follows = true;
		c.controller.back();
		voice.spoken(170);
		expect(c.state.scrollTop, "turned back on, it follows again").toBe(3400);
		expect(await c.landed()).toEqual([150, 160]);
	});

	it("with Follow the voice off, a stop then RSVP or Quick RSVP reads from the spoken word while the view has not moved (LESE-302.2)", async () => {
		const c = setup();
		const voice = c.controller.voice(vi.fn(), () => false);
		voice.spoken(150);
		voice.stop();
		c.controller.leaveBrowse();
		expect(c.controller.browseAnchor()).toBeNull();
		expect(c.controller.word()).toBe(150);
		const again = c.controller.voice(vi.fn(), () => false);
		again.spoken(160);
		again.stop();
		c.controller.rsvp().exit();
		expect(await c.landed()).toEqual([150, 160]);
	});

	it("with Follow the voice off, a stop, a skim and RSVP read from the skimmed-to view (LESE-302.2)", async () => {
		const c = setup();
		const voice = c.controller.voice(vi.fn(), () => false);
		voice.spoken(150);
		voice.stop();
		c.scrollToWord(400);
		c.controller.rsvp().exit();
		expect(await c.landed()).toEqual([150, 400]);
	});

	it("with Follow the voice off, a scroll while it reads, then a stop: Listen and RSVP read from the scrolled-to view (LESE-302.2)", async () => {
		const c = setup();
		const voice = c.controller.voice(vi.fn(), () => false);
		voice.spoken(150);
		c.scrollToWord(400);
		voice.stop();
		expect(c.controller.listenFrom()).toBe(400);
		c.controller.rsvp().exit();
		expect(await c.landed()).toEqual([150, 400]);
	});

	it("with Follow the voice off, turning it on after a stop reads on from the spoken word and the view follows again", async () => {
		const c = setup();
		let follows = false;
		const voice = c.controller.voice(vi.fn(), () => follows);
		voice.spoken(150);
		voice.stop();
		follows = true;
		expect(c.controller.listenFrom()).toBe(150);
		const browses: string[] = [];
		c.controller.onBrowse((event) => browses.push(event.kind));
		const again = c.controller.voice(vi.fn(), () => follows);
		c.clock.advance(OWNER_SAVE_MS);
		again.spoken(170);
		expect(c.state.scrollTop).toBe(3400);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(browses, "one browse, left once").toEqual(["leave"]);
		expect(await c.landed()).toEqual([150, 170]);
	});

	it("turning Follow the voice on while it reads brings the view to it and saves no older word", async () => {
		const c = setup();
		let follows = false;
		const voice = c.controller.voice(vi.fn(), () => follows);
		voice.spoken(150);
		follows = true;
		c.clock.advance(OWNER_SAVE_MS);
		voice.spoken(160);
		expect(c.state.scrollTop).toBe(3200);
		voice.stop();
		c.controller.rsvp().exit();
		expect(await c.landed()).toEqual([150, 160]);
	});

	it("turning Follow the voice on and stopping before another word, RSVP still reads from the spoken word", async () => {
		const c = setup();
		let follows = false;
		const voice = c.controller.voice(vi.fn(), () => follows);
		voice.spoken(150);
		follows = true;
		voice.stop();
		c.controller.rsvp().exit();
		expect(await c.landed()).toEqual([150]);
	});

	it("turning Follow the voice on after the user scrolled away keeps the view where the user left it", async () => {
		const c = setup();
		let follows = false;
		const voice = c.controller.voice(vi.fn(), () => follows);
		voice.spoken(150);
		c.scrollToWord(400);
		follows = true;
		voice.spoken(160);
		expect(c.state.scrollTop).toBe(8000);
		expect(c.controller.browseAnchor()?.word).toBe(160);
	});

	it("stopped while detached with Follow on, RSVP still reads from the view the user scrolled to", async () => {
		const c = setup();
		const { voice } = listen(c);
		voice.spoken(150);
		c.scrollToWord(400);
		voice.stop();
		c.controller.rsvp().exit();
		expect(await c.landed()).toEqual([150, 400]);
	});

	it("starting to listen while browsing reads from the browsed spot", async () => {
		const c = setup();
		c.controller.jump(800);
		listen(c);
		expect(c.controller.word()).toBe(800);
		expect(await c.landed()).toEqual([800]);
	});
});

describe("owner: browse after a jump (ac-1, ac-2, ac-3)", () => {
	it("a jump shows its word and saves nothing", async () => {
		const c = setup();
		c.controller.jump(5000);
		expect(c.state.scrollTop).toBe(100_000);
		expect(c.controller.word()).toBe(100);
		expect(c.controller.browseAnchor()).toEqual({ word: 100, offsetPx: 0 });
		c.scrollToWord(5010);
		expect(c.listener).not.toHaveBeenCalled();
		expect(await c.landed()).toEqual([]);
	});

	it("Back returns to the word it left, at its line's offset, and saves nothing (ac-3)", async () => {
		const c = setup();
		c.scrollTo(2010);
		c.controller.jump(5000);
		c.controller.jump(7000);
		c.scrollToWord(7050);
		c.controller.back();
		expect(c.state.scrollTop).toBe(2010);
		expect(c.controller.kept()).toEqual({ word: 101, offsetPx: 10 });
		expect(c.controller.browseAnchor()).toBeNull();
		expect(await c.landed()).toEqual([101]);
	});

	it("reading at the target takes the browse over and leaves no stale anchor (ac-2)", async () => {
		const c = setup();
		c.controller.jump(5000);
		c.readOn(5000);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(c.controller.word()).toBe(5400);
		expect(c.listener).toHaveBeenLastCalledWith(5400, "browse");
		c.controller.back();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(5400 * 30);
		c.scrollToWord(5410);
		expect(await c.landed()).toEqual([5400, 5410]);
	});

	it("Read from here saves the view's word and ends browse", async () => {
		const c = setup();
		c.controller.jump(5000);
		c.scrollToWord(5020);
		c.controller.readFromHere();
		c.controller.back();
		expect(c.controller.word()).toBe(5020);
		expect(await c.landed()).toEqual([5020]);
	});

	it("a navigate while browsing ends browse and saves its word", async () => {
		const c = setup();
		c.controller.jump(5000);
		c.controller.navigate(6000, "jump");
		expect(c.controller.browseAnchor()).toBeNull();
		expect(await c.landed()).toEqual([6000]);
	});
});

describe("owner: browse by pace (ac-1, ac-2)", () => {
	it("a scroll too fast to be reading browses from the word it left and writes that word back", async () => {
		const c = setup();
		c.scrollToWord(1200);
		c.scrollToWord(2300);
		expect(c.controller.browseAnchor()).toEqual({ word: 100, offsetPx: 0 });
		expect(c.controller.word()).toBe(100);
		expect(c.listener).toHaveBeenLastCalledWith(100, "browse");
		c.writes.calls[0].settle({ kind: "written" });
		expect(await c.landed()).toEqual([1200, 100]);
	});

	it("scrolling at reading pace never browses", async () => {
		const c = setup();
		c.readOn(100);
		expect(c.controller.browseAnchor()).toBeNull();
		expect(c.controller.word()).toBe(500);
	});

	it("reading on after a skim saves the read word last, over the anchor written back (ac-2)", async () => {
		const c = setup();
		c.scrollToWord(1200);
		c.scrollToWord(2300);
		c.readOn(2300);
		expect(c.controller.browseAnchor()).toBeNull();
		const words = await c.landed();
		expect(words.at(-1)).toBe(2700);
		expect(c.controller.word()).toBe(2700);
	});
});
