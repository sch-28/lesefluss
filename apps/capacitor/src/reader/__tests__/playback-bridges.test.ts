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
import { createRsvpBridge, createVoiceBridge } from "../shell/playback-bridges";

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
		c.controller.navigate(400, "word-tap");
		expect(c.voice.status("playing", 125)).toBe(400);
		expect(await c.landed()).toEqual([120, 125, 400]);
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
});
