// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	fakeClock,
	fakeView,
	settleLeftovers,
	testWriter,
	tick,
} from "../position/__tests__/fakes";
import { createPositionController, OWNER_SAVE_MS } from "../position/controller";
import { createVoiceBridge } from "../shell/playback-bridges";
import { createRsvpBridge } from "../shell/rsvp-bridge";

afterEach(settleLeftovers);

const setup = (word = 100) => {
	const clock = fakeClock();
	const { writer, writes } = testWriter({ persistedWord: word, now: clock.now });
	const controller = createPositionController({ word, wordCount: 100_000, writer, now: clock.now });
	const { view, state } = fakeView();
	controller.attach(view);
	const landed = async () => {
		await tick();
		await settleLeftovers();
		return writes.words();
	};
	return { controller, clock, state, landed };
};

describe("RSVP bridge", () => {
	it("saves the played words on the cadence and a step at once", async () => {
		const c = setup();
		const rsvp = createRsvpBridge(c.controller);
		rsvp.enter();
		expect(c.controller.playback()).toBe("rsvp");
		rsvp.report(110, true);
		rsvp.report(120, true);
		rsvp.report(118, false);
		expect(await c.landed()).toEqual([110, 118]);
	});

	it("N10t: a move shown on RSVP's screen saves as that move, not as RSVP's pause reporting it back", async () => {
		const c = setup();
		const sources: string[] = [];
		c.controller.subscribe((_word, source) => sources.push(source));
		const rsvp = createRsvpBridge(c.controller, undefined, {
			show: (word) => rsvp.report(word, false),
			isPlaying: () => false,
		});
		rsvp.enter();
		c.controller.navigate(400, "jump");
		expect(c.controller.word()).toBe(400);
		expect(sources).toEqual(["jump"]);
		expect(await c.landed()).toEqual([400]);
	});

	it("after a switch to the layout, RsvpView's unmount report of its old word changes nothing (trap 1)", async () => {
		const c = setup();
		const rsvp = createRsvpBridge(c.controller);
		rsvp.enter();
		rsvp.report(300, false);
		rsvp.exit();
		expect(rsvp.isOn()).toBe(false);
		expect(c.controller.playback()).toBeNull();
		expect(c.state.scrollTop).toBe(300 * 20);
		rsvp.report(250, false);
		expect(c.controller.word()).toBe(300);
		expect(await c.landed()).toEqual([300]);
	});

	it("leaving mid-play saves the word held back for its cadence, with no frame to wait for (trap 4)", async () => {
		const c = setup();
		const rsvp = createRsvpBridge(c.controller);
		rsvp.enter();
		rsvp.report(110, true);
		c.clock.advance(OWNER_SAVE_MS / 2);
		rsvp.report(140, true);
		void c.controller.flush();
		expect(await c.landed()).toEqual([110, 140]);
	});
});

describe("RSVP with audio (LESE-261)", () => {
	const audioSetup = () => {
		const c = setup();
		const moveVoice = vi.fn();
		const voice = createVoiceBridge(c.controller, moveVoice);
		return { ...c, moveVoice, voice, rsvp: createRsvpBridge(c.controller, voice.isOn) };
	};

	it("entered under a playing voice, RSVP leaves it the position; the spoken word's own reports change nothing", async () => {
		const c = audioSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.rsvp.enter();
		expect(c.controller.playback()).toBe("voice");
		c.rsvp.report(120, false);
		c.clock.advance(OWNER_SAVE_MS);
		c.voice.spoken(130);
		c.rsvp.report(130, false);
		expect(c.moveVoice).not.toHaveBeenCalled();
		expect(await c.landed()).toEqual([120, 130]);
	});

	it("a step while the voice plays moves the voice there; paused, it is the reader's spot the voice reads on from", async () => {
		const c = audioSetup();
		c.rsvp.enter();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.rsvp.report(140, false);
		expect(c.moveVoice).toHaveBeenCalledWith(140);
		expect(await c.landed()).toEqual([120, 140]);
		c.voice.spoken(140);
		c.voice.status("paused", 140);
		c.rsvp.report(160, false);
		expect(c.controller.word()).toBe(160);
		expect(c.voice.status("playing", 140)).toBe(160);
		expect(await c.landed()).toEqual([120, 140, 160]);
	});

	it("leaving RSVP with a jump while the voice's pause is on its way: the voice stays put and the jump is the reader's spot", async () => {
		const c = audioSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.rsvp.enter();
		c.voice.pausing();
		c.rsvp.exit();
		c.controller.jump(5000);
		c.voice.status("paused", 120);
		expect(c.moveVoice).not.toHaveBeenCalled();
		expect(c.controller.word()).toBe(5000);
		expect(c.voice.status("playing", 120)).toBe(5000);
		expect(await c.landed()).toEqual([120, 5000]);
	});

	it("once the voice is off, RSVP takes the position back for its own words", async () => {
		const c = audioSetup();
		c.rsvp.enter();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(150);
		c.voice.status("off", 150);
		c.rsvp.report(170, false);
		expect(c.controller.playback()).toBe("rsvp");
		expect(await c.landed()).toEqual([150, 170]);
		c.rsvp.report(180, true);
		c.rsvp.exit();
		expect(c.controller.playback()).toBeNull();
		expect(c.state.scrollTop).toBe(180 * 20);
		expect(await c.landed()).toEqual([150, 170, 180]);
	});
});

describe("voice bridge", () => {
	const voiceSetup = () => {
		const c = setup();
		const moveVoice = vi.fn();
		return { ...c, moveVoice, voice: createVoiceBridge(c.controller, moveVoice) };
	};

	it("a restart of the speech keeps the one voice owner; the spoken word is followed and saved", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.voice.starting();
		c.clock.advance(OWNER_SAVE_MS);
		c.voice.spoken(130);
		expect(c.controller.playback()).toBe("voice");
		expect(c.state.scrollTop).toBe(130 * 20);
		expect(await c.landed()).toEqual([120, 130]);
	});

	it("pause saves the last spoken word; a resume after the reader moved reads on from the reader's word", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.clock.advance(OWNER_SAVE_MS / 2);
		c.voice.spoken(125);
		expect(c.voice.status("paused", 125)).toBeNull();
		expect(c.controller.playback()).toBeNull();
		expect(await c.landed()).toEqual([120, 125]);
		expect(c.voice.status("playing", 125)).toBeNull();
		c.voice.status("paused", 125);
		c.controller.tapWord(400);
		expect(c.voice.status("playing", 125)).toBe(400);
		expect(await c.landed()).toEqual([120, 125, 400]);
	});

	it("with Follow the voice off, a sentence skip while paused moves the saved word and the resume reads on from it (LESE-302.2)", async () => {
		const c = setup();
		const voice = createVoiceBridge(c.controller, vi.fn(), () => false);
		voice.starting();
		voice.status("playing", null);
		voice.spoken(120);
		voice.status("paused", 120);
		voice.skipping();
		voice.spoken(140);
		expect(c.controller.word()).toBe(140);
		expect(c.state.scrollTop, "the view stays").toBe(100 * 20);
		expect(voice.status("playing", 140)).toBeNull();
		expect(await c.landed()).toEqual([120, 140]);
	});

	it("a page turn while speaking detaches; the next spoken word does not take the page back (trap 3)", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.state.scrollTop = 500 * 20;
		c.controller.turn();
		c.voice.spoken(121);
		c.voice.spoken(122);
		expect(c.state.scrollTop).toBe(500 * 20);
		expect(c.controller.browseAnchor()?.word).toBe(122);
		expect(c.controller.word()).toBe(122);
	});

	it("leaving mid-speech saves the latest spoken word, with no frame to wait for (trap 4)", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		for (let word = 120; word <= 150; word++) c.voice.spoken(word);
		void c.controller.flush();
		expect(await c.landed()).toEqual([120, 150]);
	});

	it("I23: a voice that died while the app was away hands the position to the view first, then its last spoken word is saved", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.clock.advance(OWNER_SAVE_MS / 2);
		c.voice.spoken(170);

		c.voice.status("off", 170);

		expect(c.controller.playback()).toBeNull();
		expect(c.controller.word()).toBe(170);
		expect(await c.landed()).toEqual([120, 170]);
		c.controller.navigate(200, "settle");
		c.voice.spoken(175);
		expect(c.controller.word()).toBe(200);
		expect(await c.landed()).toEqual([120, 170, 200]);
	});

	it("off hands the position back to the view; a later spoken report changes nothing", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.voice.status("off", 120);
		expect(c.controller.playback()).toBeNull();
		c.voice.spoken(180);
		expect(c.controller.word()).toBe(120);
		expect(await c.landed()).toEqual([120]);
	});

	it("LESE-253: a sentence skip while paused moves and saves the reader's spot; the resume reads on from it", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.voice.status("paused", 120);
		c.voice.skipping();
		c.voice.spoken(140);
		expect(c.controller.word()).toBe(140);
		expect(c.state.scrollTop).toBe(140 * 20);
		expect(await c.landed()).toEqual([120, 140]);
		expect(c.voice.status("playing", 140)).toBeNull();
		c.voice.spoken(150);
		expect(c.moveVoice).not.toHaveBeenCalled();
	});

	it("LESE-253: once the reader moved while paused, a skip moves only the voice, as in the classic reader", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.voice.status("paused", 120);
		c.controller.tapWord(200);
		c.voice.skipping();
		c.voice.spoken(140);
		expect(c.controller.word()).toBe(200);
		expect(await c.landed()).toEqual([120, 200]);

		c.controller.jump(300);
		const shown = c.state.scrollTop;
		c.voice.skipping();
		c.voice.spoken(160);
		expect(c.state.scrollTop, "the jumped-to view stays").toBe(shown);
		expect(await c.landed()).not.toContain(160);
	});

	it("LESE-253: a skip while playing is a spoken word like any other: saved on the cadence, nothing extra", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.voice.skipping();
		c.voice.spoken(140);
		expect(c.controller.word()).toBe(140);
		expect(await c.landed()).toEqual([120]);
		c.clock.advance(OWNER_SAVE_MS);
		c.voice.spoken(150);
		expect(await c.landed()).toEqual([120, 150]);
	});

	it("LESE-253: a skip that reports no word leaves the next spoken word to the voice", async () => {
		const c = voiceSetup();
		c.voice.starting();
		c.voice.status("playing", null);
		c.voice.spoken(120);
		c.voice.status("paused", 120);
		c.voice.skipping();
		c.voice.status("playing", 120);
		c.voice.spoken(125);
		c.voice.status("paused", 125);
		c.voice.spoken(300);
		expect(c.controller.word()).toBe(125);
	});
});
