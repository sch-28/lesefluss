import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	JOIN_FADE_SECONDS,
	LEAD_SECONDS,
	MARGIN_SECONDS,
	playPiece,
	SEGMENT_SECONDS,
} from "../piece-player";
import { fakeContext } from "./fake-context";

const SECONDS = 100;
const SEGMENTS = 4;
const HALF = JOIN_FADE_SECONDS / 2;

function setup({
	from = 0,
	decode = async () => {},
}: {
	from?: number;
	decode?: (index: number) => Promise<unknown>;
} = {}) {
	const audio = fakeContext();
	const loads: number[] = [];
	const onEnded = vi.fn();
	const onFail = vi.fn();
	const loadSegment = async (index: number) => {
		loads.push(index);
		await decode(index);
		return { index } as unknown as AudioBuffer;
	};
	const player = playPiece(
		{
			context: audio.context as unknown as BaseAudioContext,
			destination: {} as AudioNode,
			seconds: SECONDS,
			segmentCount: SEGMENTS,
			loadSegment,
			onEnded,
			onFail,
		},
		from,
	);
	/** When a segment sounds, and which part of the piece. */
	const voice = (n: number) => {
		const [when, offset, duration] = audio.sources[n].start.mock.calls[0];
		const start = offset - MARGIN_SECONDS + (loads[n] as number) * SEGMENT_SECONDS;
		return { when, until: when + (duration as number), start, end: start + (duration as number) };
	};
	const gain = (n: number, time: number) => audio.gains[n].gain.at(time);
	return { audio, loads, player, onEnded, onFail, voice, gain };
}

const slow = (slowIndex: number, ms: number) => (index: number) =>
	new Promise((done) => setTimeout(done, index === slowIndex ? ms : 0));
const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe("playPiece (LESE-435.1)", () => {
	it("plays the whole piece, each segment leading into the next at the same position", async () => {
		const { audio, voice, gain, player, onEnded } = setup();
		await wait(SECONDS + 1);
		expect(audio.sources).toHaveLength(SEGMENTS);
		const origin = voice(0).when;
		for (let n = 0; n < SEGMENTS; n++) {
			expect(voice(n).when - voice(n).start).toBeCloseTo(origin, 6);
		}
		expect(voice(0).start).toBe(0);
		expect(gain(0, origin)).toBe(1);
		for (let n = 1; n < SEGMENTS; n++) {
			const join = origin + n * SEGMENT_SECONDS;
			expect(voice(n).when).toBeCloseTo(join - HALF, 6);
			expect(gain(n, voice(n).when - 0.001)).toBe(0);
			expect(voice(n - 1).until).toBeCloseTo(join + HALF, 6);
			for (const share of [-0.9, -0.5, 0, 0.5, 0.9]) {
				const time = join + share * HALF;
				expect(gain(n - 1, time) + gain(n, time)).toBeCloseTo(1, 6);
				expect(gain(n, time)).toBeCloseTo((1 + share) / 2, 4);
			}
		}
		expect(voice(SEGMENTS - 1).end).toBeCloseTo(SECONDS + MARGIN_SECONDS, 6);
		expect(gain(SEGMENTS - 1, origin + SECONDS)).toBe(1);
		expect(onEnded).toHaveBeenCalledTimes(1);
		expect(player.position()).toBe(SECONDS);
	});

	it("holds the playing segment and one ahead, and lets a finished one go", async () => {
		const { audio, loads } = setup();
		await wait(SEGMENT_SECONDS - 1);
		expect(loads).toEqual([0, 1]);
		await wait(2);
		expect(loads).toEqual([0, 1, 2]);
		expect(audio.sources.filter((s) => s.buffer !== null)).toHaveLength(2);
		expect(audio.sources[0].disconnect).toHaveBeenCalled();
	});

	it("goes on from the same position when a segment comes late, over nothing still sounding", async () => {
		const { voice, gain, player } = setup({
			decode: slow(1, 35_000),
		});
		await wait(33);
		expect(player.position()).toBe(SEGMENT_SECONDS);
		await wait(80);
		const late = voice(1);
		expect(late.start).toBeCloseTo(SEGMENT_SECONDS - HALF, 6);
		expect(late.when).toBeCloseTo(1000 + 35 + LEAD_SECONDS, 2);
		expect(late.when).toBeGreaterThanOrEqual(voice(0).until);
		expect(gain(1, late.when)).toBe(0);
		expect(gain(1, late.when + JOIN_FADE_SECONDS)).toBeCloseTo(1, 6);
		expect(voice(2).when - voice(2).start).toBeCloseTo(late.when - late.start, 6);
		expect(player.position()).toBe(SECONDS);
	});

	it("waits for the fade out of the last segment when the next comes just too late to join it", async () => {
		const { voice } = setup({
			decode: slow(1, 29_990),
		});
		await wait(31);
		expect(voice(1).when).toBeGreaterThanOrEqual(voice(0).until - 1e-6);
		expect(voice(1).when).toBeLessThan(voice(0).until + 0.01);
		expect(voice(1).start).toBeCloseTo(SEGMENT_SECONDS - HALF, 6);
	});

	it("starts in the middle with a fade in", async () => {
		const { loads, voice, gain, player } = setup({ from: 42.5 });
		expect(player.position()).toBe(42.5);
		await wait(1);
		expect(loads).toEqual([1, 2]);
		expect(voice(0).start).toBeCloseTo(42.5, 6);
		expect(gain(0, voice(0).when - 0.001)).toBe(0);
		expect(gain(0, voice(0).when)).toBe(0);
		expect(player.position()).toBeCloseTo(43.5 - LEAD_SECONDS, 2);
	});

	it("starts a little earlier when asked for a position inside a join, or the end", async () => {
		const { voice, gain } = setup({ from: SEGMENT_SECONDS - 0.01 });
		await wait(1);
		expect(voice(0).start).toBeCloseTo(SEGMENT_SECONDS - 2 * JOIN_FADE_SECONDS, 6);
		expect(gain(0, voice(0).when + JOIN_FADE_SECONDS)).toBeCloseTo(1, 6);
		const atEnd = setup({ from: SECONDS });
		await wait(1);
		expect(atEnd.onEnded).toHaveBeenCalled();
	});

	it("loads both segments first when it starts just before a join", async () => {
		const { voice, loads } = setup({ from: SEGMENT_SECONDS - 0.5, decode: slow(1, 3000) });
		await wait(5);
		expect(loads.slice(0, 2)).toEqual([0, 1]);
		expect(voice(1).when).toBeCloseTo(voice(0).until - JOIN_FADE_SECONDS, 6);
	});

	it("stops at once, keeps its position and drops a segment still loading", async () => {
		const { audio, player, onEnded } = setup({
			decode: slow(1, 5000),
		});
		await wait(3);
		player.stop();
		const position = player.position();
		expect(position).toBeCloseTo(3 - LEAD_SECONDS, 2);
		await wait(60);
		expect(audio.sources).toHaveLength(1);
		expect(audio.sources[0].stop).toHaveBeenCalled();
		expect(player.position()).toBe(position);
		expect(onEnded).not.toHaveBeenCalled();
	});

	it("reports a segment that does not load, once, and plays out what it has", async () => {
		const { audio, player, onEnded, onFail } = setup({
			decode: async (index) => {
				if (index === 1) throw new Error("broken");
			},
		});
		await wait(10);
		expect(onFail).toHaveBeenCalledTimes(1);
		expect(audio.sources[0].stop).not.toHaveBeenCalled();
		await wait(30);
		expect(player.position()).toBe(SEGMENT_SECONDS);
		expect(onFail).toHaveBeenCalledTimes(1);
		expect(onEnded).not.toHaveBeenCalled();
	});
});
