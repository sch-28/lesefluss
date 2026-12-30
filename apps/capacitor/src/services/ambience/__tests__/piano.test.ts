import type { AmbienceLayerId } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AFTER_FADE_MS, createAmbienceEngine, type LayerStatuses, LIMITER_DB } from "../engine";
import {
	AFTER_PIANO_FADE_MS,
	type MusicSource,
	PAUSE_SECONDS,
	PIANO_FADE_SECONDS,
	type PianoState,
} from "../piano";
import { LEAD_SECONDS, MARGIN_SECONDS, SEGMENT_SECONDS } from "../piece-player";
import { PIECE_CANDIDATES, type PianoPiece } from "../pieces";
import type { AmbiencePlan } from "../plan";
import { fakeContext } from "./fake-context";

const SECONDS = 70;
const pieceOf = (id: string): PianoPiece =>
	({
		id,
		composer: `${id} composer`,
		title: `${id} title`,
		seconds: SECONDS,
		segments: [0, 1, 2].map((n) => ({ offset: n * 10, bytes: 10 })),
	}) as PianoPiece;
const [a, b, c] = ["a", "b", "c"].map(pieceOf);

function setup(onDevice: PianoPiece[], random: () => number = () => 0.5) {
	let pieces = onDevice;
	const listeners = new Set<() => void>();
	const contexts: ReturnType<typeof fakeContext>[] = [];
	const read = vi.fn<MusicSource["read"]>(async () => new Uint8Array(10));
	const onUnplayable = vi.fn<MusicSource["onUnplayable"]>();
	const fetchFile = vi.fn(async () => new ArrayBuffer(8));
	let statuses: LayerStatuses = {};
	let piano: PianoState = { piece: null, failed: [] };
	const engine = createAmbienceEngine({
		createContext: () => {
			const next = fakeContext();
			contexts.push(next);
			return next.context as unknown as AudioContext;
		},
		fetchFile,
		onGesture: () => () => {},
		onStatus: (next, nextPiano) => {
			statuses = next;
			piano = nextPiano;
		},
		music: {
			pieces: () => pieces,
			subscribe: (listener) => {
				listeners.add(listener);
				return () => void listeners.delete(listener);
			},
			read,
			onUnplayable,
		},
		random,
	});
	const audio = () => contexts[contexts.length - 1];
	const wait = async (seconds: number) => {
		await vi.advanceTimersByTimeAsync(seconds * 1000);
	};
	/** Every scheduled segment: which part of a piece, and when on the context's clock. */
	const starts = () =>
		audio()
			.sources.filter((s) => !s.loop)
			.map((source) => {
				const [when, offset, duration] = source.start.mock.calls[0];
				return { source, when, offset: offset - MARGIN_SECONDS, until: when + (duration ?? 0) };
			});
	return {
		engine,
		read,
		onUnplayable,
		fetchFile,
		contexts,
		audio,
		wait,
		starts,
		statuses: () => statuses,
		piano: () => piano,
		piece: () => piano.piece as PianoPiece,
		/** Where the reads went, first segments only: one per piece begun at its start. */
		begun: () => read.mock.calls.filter(([, offset]) => offset === 0).map(([piece]) => piece.id),
		setPieces(next: PianoPiece[]) {
			pieces = next;
			for (const listener of listeners) listener();
		},
		/** Master, the piano's volume, its fade. */
		gains: () =>
			audio()
				.gains.slice(0, 3)
				.map((g) => g.gain),
	};
}

const plan = (
	layers: Partial<Record<AmbienceLayerId, number>> = { piano: 0.5 },
	over: Partial<AmbiencePlan> = {},
): AmbiencePlan => ({
	mode: "playing",
	master: 0.5,
	layers: Object.entries(layers).map(([id, volume]) => ({ id: id as AmbienceLayerId, volume })),
	...over,
});
const HELD = plan(undefined, { mode: "held" });
const RELEASED = plan(undefined, { mode: "released" });
/** The position in the piece a segment read at `byteOffset` starts from. */
const positionOf = (t: ReturnType<typeof setup>, n: number) => {
	const [, byteOffset] = t.read.mock.calls[n];
	return (byteOffset / 10) * SEGMENT_SECONDS + t.starts()[n].offset;
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("piano layer (LESE-435.4)", () => {
	it.each([
		[0, PAUSE_SECONDS.min],
		[0.999, PAUSE_SECONDS.max],
	])("plays a piece whole, pauses 2 to 4 s, and goes on with another (random %f)", async (random, pause) => {
		const t = setup([a, b], () => random);
		t.engine.apply(plan());
		await t.wait(0.1);
		const first = t.piece();
		expect(t.statuses()).toEqual({ piano: "playing" });
		await t.wait(SECONDS + 4.5);
		const [start, , last, next] = t.starts();
		expect(start.offset).toBe(0);
		expect(last.until - start.when).toBeCloseTo(SECONDS + MARGIN_SECONDS, 2);
		expect(next.offset).toBe(0);
		expect(next.when - last.until).toBeCloseTo(pause, 1);
		expect(t.gains()[2].at(next.when)).toBe(1);
		expect(t.piece()).not.toBe(first);
		expect(new Set(t.begun())).toEqual(new Set(["a", "b"]));
	});

	it("fades in over 1 to 2 s from the moment the piece sounds", async () => {
		const t = setup([a]);
		t.engine.apply(plan());
		await t.wait(0.1);
		const [{ when }] = t.starts();
		const [, volume, fade] = t.gains();
		expect(PIANO_FADE_SECONDS).toBeGreaterThanOrEqual(1);
		expect(PIANO_FADE_SECONDS).toBeLessThanOrEqual(2);
		expect(fade.at(when)).toBe(0);
		expect(fade.at(when + PIANO_FADE_SECONDS / 2)).toBeCloseTo(0.5, 2);
		expect(fade.at(when + PIANO_FADE_SECONDS)).toBeCloseTo(1);
		await t.wait(1);
		expect(volume.value).toBeCloseTo(0.5);
	});

	it("is held in place, also between two pieces, and fades back in", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan());
		await t.wait(10);
		t.engine.apply(HELD);
		await t.wait(AFTER_FADE_MS / 1000);
		const heldAt = t.audio().context.currentTime;
		await t.wait(600);
		expect(t.audio().context.currentTime).toBe(heldAt);
		expect(t.starts()).toHaveLength(2);
		t.engine.apply(plan());
		await t.wait(0);
		expect(t.audio().context.currentTime).toBeCloseTo(heldAt, 6);
		const fade = t.gains()[2];
		expect(fade.at(heldAt)).toBe(0);
		await t.wait(PIANO_FADE_SECONDS / 2);
		expect(fade.value).toBeCloseTo(0.5, 2);
		await t.wait(PIANO_FADE_SECONDS / 2);
		expect(fade.value).toBeCloseTo(1);
		expect(t.starts()[0].source.stop).not.toHaveBeenCalled();

		await t.wait(SECONDS - 10 - PIANO_FADE_SECONDS + 1);
		const waiting = t.starts()[3];
		expect(waiting.when).toBeGreaterThan(t.audio().context.currentTime);
		t.engine.apply(HELD);
		await t.wait(600);
		t.engine.apply(plan());
		await t.wait(0);
		expect(waiting.when).toBeGreaterThan(t.audio().context.currentTime);
		await t.wait(5);
		expect(t.gains()[2].value).toBeCloseTo(1);
		expect(t.starts()).toHaveLength(5);
	});

	it("taken out while held, is not heard on the return", async () => {
		const t = setup([a]);
		t.engine.apply(plan({ piano: 0.5, rain: 0.5 }));
		await t.wait(10);
		t.engine.apply(HELD);
		await t.wait(60);
		t.engine.apply(plan({ rain: 0.5 }));
		await t.wait(0.2);
		expect(t.gains()[2].value).toBe(0);
		await t.wait(2);
		expect(t.starts().every(({ source }) => source.buffer === null)).toBe(true);
	});

	it("stopped while held, starts at its place", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan());
		await t.wait(42);
		const piece = t.piece();
		t.engine.apply(HELD);
		await t.wait(60);
		t.engine.skip();
		t.engine.apply(RELEASED);
		await t.wait(60);
		const before = t.read.mock.calls.length;
		t.engine.apply(plan());
		await t.wait(0.1);
		expect(t.piece()).toBe(piece);
		expect(t.read.mock.calls[before][1]).toBe(10);
		const position = SEGMENT_SECONDS + t.starts()[0].offset;
		expect(position).toBeCloseTo(42 + AFTER_FADE_MS / 1000 - LEAD_SECONDS, 1);
	});

	it("plays over five recordings", async () => {
		const t = setup([a]);
		const five = { rain: 0.5, wind: 0.5, waves: 0.5, fire: 0.5, cafe: 0.5 };
		t.engine.apply(plan({ ...five, piano: 0.5 }));
		await t.wait(1);
		expect(Object.values(t.statuses())).toEqual(Array(6).fill("playing"));
		expect(t.audio().sources.filter((s) => s.loop)).toHaveLength(5);
	});

	it("skips a stored piece that is gone, says so, and keeps the rest playing", async () => {
		const t = setup([a, b, c]);
		t.read.mockImplementation(async (piece) => {
			if (piece === a) throw new Error("gone");
			return new Uint8Array(10);
		});
		t.engine.apply(plan({ piano: 0.5, rain: 0.5 }));
		await t.wait(5 * (SECONDS + 5));
		expect(t.piano().failed).toEqual([a]);
		expect(t.statuses()).toEqual({ piano: "playing", rain: "playing" });
		expect(t.begun().filter((id) => id === "a")).toHaveLength(1);
		expect(t.audio().sources.find((s) => s.loop)?.stop).not.toHaveBeenCalled();
	});

	it("fades out of a piece whose next segment does not decode, or is cut short", async () => {
		for (const broken of ["decode", "length"]) {
			const t = setup([a, b]);
			t.engine.apply(plan());
			await t.wait(20);
			const first = t.piece();
			if (broken === "decode") {
				t.audio().context.decodeAudioData.mockRejectedValueOnce(new Error("bad"));
			} else {
				t.read.mockResolvedValueOnce(new Uint8Array(3));
			}
			await t.wait(SEGMENT_SECONDS - 19);
			expect(t.piano().failed).toEqual([first]);
			expect(t.onUnplayable.mock.calls).toEqual([[first]]);
			expect(t.piece()).not.toBe(first);
			await t.wait(AFTER_PIANO_FADE_MS / 1000 + 0.1);
			expect(t.starts()[1].source.stop).toHaveBeenCalled();
			expect(t.starts()[2].offset).toBe(0);
			expect(t.gains()[2].value).toBe(1);
			expect(t.statuses()).toEqual({ piano: "playing" });
		}
	});

	it("fails when no stored piece plays, without trying for ever, and retry starts it", async () => {
		const t = setup([a, b]);
		t.read.mockRejectedValue(new Error("gone"));
		t.engine.apply(plan());
		await t.wait(600);
		expect(t.statuses()).toEqual({ piano: "failed" });
		expect(t.read).toHaveBeenCalledTimes(2);
		t.read.mockResolvedValue(new Uint8Array(10));
		t.engine.retry();
		await t.wait(1);
		expect(t.statuses()).toEqual({ piano: "playing" });
		expect(t.piano().failed).toEqual([]);
	});

	it("moves to a new volume without a jump or a restart", async () => {
		const t = setup([a]);
		t.engine.apply(plan());
		await t.wait(5);
		t.engine.apply(plan({ piano: 0.1 }));
		const volume = t.gains()[1];
		expect(volume.value).toBeCloseTo(0.5);
		await t.wait(0.1);
		expect(volume.value).toBeGreaterThan(0.1);
		expect(volume.value).toBeLessThan(0.5);
		await t.wait(1);
		expect(volume.value).toBeCloseTo(0.1);
		expect(t.starts()).toHaveLength(2);
	});

	it("a volume set before there is a piece holds once one arrives", async () => {
		const t = setup([]);
		t.engine.apply(plan());
		await t.wait(1);
		t.engine.apply(plan({ piano: 0.1 }));
		t.setPieces([a]);
		await t.wait(1);
		expect(t.gains()[1].value).toBeCloseTo(0.1);
	});

	it("a broken piece that is removed and stored again plays again", async () => {
		const t = setup([a]);
		t.read.mockRejectedValueOnce(new Error("gone"));
		t.engine.apply(plan());
		await t.wait(1);
		expect(t.statuses()).toEqual({ piano: "failed" });
		t.setPieces([]);
		t.setPieces([a]);
		await t.wait(1);
		expect(t.piano().failed).toEqual([]);
		expect(t.statuses()).toEqual({ piano: "playing" });
	});

	it("removed, fades out, then stops every scheduled segment and lets its buffers go", async () => {
		const t = setup([a]);
		t.engine.apply(plan({ piano: 0.5, rain: 0.5 }));
		await t.wait(5);
		t.engine.apply(plan({ rain: 0.5 }));
		expect(t.statuses()).toEqual({ rain: "playing" });
		await t.wait(1);
		expect(t.starts()[0].source.stop).not.toHaveBeenCalled();
		await t.wait(1);
		expect(t.starts()).toHaveLength(2);
		for (const { source } of t.starts()) {
			expect(source.stop).toHaveBeenCalled();
			expect(source.disconnect).toHaveBeenCalled();
			expect(source.buffer).toBeNull();
		}
		expect(t.piano().piece).toBeNull();
		expect(t.audio().sources.find((s) => s.loop)?.stop).not.toHaveBeenCalled();
	});

	it("Stop fades the piano out, and Start goes on from there with a fade in", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan());
		await t.wait(42);
		const piece = t.piece();
		const reads = t.read.mock.calls.length;
		t.engine.apply(RELEASED);
		await t.wait(PIANO_FADE_SECONDS / 2);
		expect(t.gains()[2].value).toBeCloseTo(0.5, 2);
		expect(t.audio().context.close).not.toHaveBeenCalled();
		await t.wait(1);
		expect(t.audio().context.close).toHaveBeenCalled();
		expect(t.statuses()).toEqual({});
		await t.wait(600);
		t.engine.apply(plan());
		await t.wait(0.1);
		expect(t.contexts).toHaveLength(2);
		expect(t.piece()).toBe(piece);
		const [from] = t.starts();
		expect(t.read.mock.calls[reads][1]).toBe(10);
		expect(SEGMENT_SECONDS + from.offset).toBeCloseTo(42 - LEAD_SECONDS, 1);
		expect(t.gains()[2].at(from.when)).toBe(0);
		expect(t.gains()[2].at(from.when + PIANO_FADE_SECONDS)).toBeCloseTo(1);
	});

	it("taken out and put back, goes on at its place, even stopped in a piece's last second", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan({ piano: 0.5, rain: 0.5 }));
		await t.wait(SECONDS - 1);
		const piece = t.piece();
		t.engine.apply(plan({ rain: 0.5 }));
		await t.wait(10);
		const before = t.starts().length;
		t.engine.apply(plan({ piano: 0.5, rain: 0.5 }));
		await t.wait(0.1);
		expect(t.piece()).toBe(piece);
		expect(positionOf(t, before)).toBeCloseTo(SECONDS - 1 - LEAD_SECONDS, 1);
	});

	it("back during its fade-out, plays on", async () => {
		const t = setup([a]);
		t.engine.apply(plan());
		await t.wait(5);
		t.engine.apply(RELEASED);
		await t.wait(1);
		t.engine.apply(plan());
		await t.wait(5);
		expect(t.contexts).toHaveLength(1);
		expect(t.starts()).toHaveLength(2);
		expect(t.starts()[0].source.stop).not.toHaveBeenCalled();
		expect(t.gains()[2].value).toBeCloseTo(1);
	});

	it("a new engine starts a new shuffle at the start of a piece", async () => {
		const first = setup([a, b], () => 0);
		first.engine.apply(plan());
		await first.wait(42);
		first.engine.apply(RELEASED);
		const second = setup([a, b], () => 0.9);
		second.engine.apply(plan());
		await second.wait(0.1);
		expect(second.piece()).not.toBe(first.piece());
		expect(positionOf(second, 0)).toBe(0);
	});

	it("without a piece on the device, waits in the mix and asks for nothing", async () => {
		const t = setup([]);
		t.engine.apply(plan());
		await t.wait(1);
		expect(t.statuses()).toEqual({ piano: "not-downloaded" });
		t.engine.retry();
		await t.wait(1);
		expect(t.statuses()).toEqual({ piano: "not-downloaded" });
		expect(t.read).not.toHaveBeenCalled();
		expect(t.fetchFile).not.toHaveBeenCalled();
		t.setPieces([a]);
		await t.wait(0.1);
		expect(t.statuses()).toEqual({ piano: "playing" });
	});

	it("a piece that arrives joins without a break; one that is removed fades out", async () => {
		const t = setup([a]);
		t.engine.apply(plan());
		await t.wait(5);
		t.setPieces([a, b]);
		await t.wait(5);
		expect(t.starts()).toHaveLength(2);
		expect(t.gains()[2].value).toBe(1);
		await t.wait(SECONDS);
		expect(t.piece()).toBe(b);
		t.setPieces([a]);
		expect(t.piece()).toBe(a);
		await t.wait(3);
		expect(t.statuses()).toEqual({ piano: "playing" });
		t.setPieces([]);
		expect(t.statuses()).toEqual({ piano: "not-downloaded" });
		await t.wait(3);
		expect(t.starts().every(({ source }) => source.buffer === null)).toBe(true);
	});

	it("Skip fades the piece out and starts the next one from its first note", async () => {
		const t = setup([a, b, c]);
		t.engine.apply(plan());
		await t.wait(5);
		const first = t.piece();
		const skippedAt = t.audio().context.currentTime;
		t.engine.skip();
		const second = t.piece();
		expect(second).not.toBe(first);
		await t.wait(PIANO_FADE_SECONDS / 2);
		expect(t.gains()[2].value).toBeCloseTo(0.5, 2);
		await t.wait(1.2);
		expect(t.starts()[0].source.stop).toHaveBeenCalled();
		const next = t.starts()[2];
		expect(next.when - skippedAt).toBeLessThan(2);
		expect(next.offset).toBe(0);
		expect(t.gains()[2].at(next.when)).toBe(1);

		t.engine.skip();
		t.engine.skip();
		await t.wait(2);
		expect(t.begun()).toEqual([first.id, second.id, t.piece().id]);
	});

	it("skipped again while the next piece loads, or in the pause, never sounds that piece", async () => {
		const t = setup([a, b, c]);
		t.engine.apply(plan());
		await t.wait(5);
		t.read.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 300));
			return new Uint8Array(10);
		});
		t.engine.skip();
		await t.wait(1.7);
		const loading = t.piece();
		const before = t.starts().length;
		t.engine.skip();
		await t.wait(1);
		const third = t.piece();
		expect(third).not.toBe(loading);
		expect(t.begun().at(-1)).toBe(third.id);
		expect(t.starts()[before].source.stop).not.toHaveBeenCalled();
		expect(t.starts()[before].offset).toBe(0);
		expect(t.gains()[2].value).toBe(1);

		await t.wait(SECONDS + 0.5);
		const waiting = t.piece();
		t.engine.skip();
		await t.wait(1);
		const last = t.starts().at(-2);
		expect(t.piece()).not.toBe(waiting);
		expect(last?.when).toBeLessThan(t.audio().context.currentTime);
		expect(t.gains()[2].value).toBe(1);
	});

	it("skipped in a piece's last second, goes on by one piece only", async () => {
		const t = setup([a, b, c]);
		t.engine.apply(plan());
		await t.wait(SECONDS - 0.5);
		t.engine.skip();
		const next = t.piece();
		await t.wait(5);
		expect(t.piece()).toBe(next);
		expect(t.begun()).toHaveLength(2);
	});

	it("a segment that fails during the Stop fade does not change the piece", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan());
		await t.wait(20);
		const piece = t.piece();
		t.read.mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 1000));
			throw new Error("gone");
		});
		const reads = t.read.mock.calls.length;
		while (t.read.mock.calls.length === reads) await t.wait(0.1);
		t.engine.apply(RELEASED);
		await t.wait(5);
		t.engine.apply(plan());
		await t.wait(0.1);
		expect(t.piece()).toBe(piece);
	});

	it("stopped during a skip, starts with the piece skipped to", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan());
		await t.wait(42);
		t.engine.skip();
		const next = t.piece();
		await t.wait(0.5);
		t.engine.apply(RELEASED);
		await t.wait(5);
		t.engine.skip();
		t.engine.apply(plan());
		await t.wait(0.1);
		expect(t.piece()).toBe(next);
		expect(t.starts()[0].offset).toBe(0);
	});

	it("held during a skip, the next piece waits for the return", async () => {
		const t = setup([a, b]);
		t.engine.apply(plan());
		await t.wait(5);
		t.engine.skip();
		await t.wait(0.5);
		t.engine.apply(HELD);
		await t.wait(60);
		t.engine.apply(plan());
		await t.wait(3);
		expect(t.starts()[2].offset).toBe(0);
		expect(t.starts()[2].when).toBeLessThan(t.audio().context.currentTime);
		expect(t.starts()[2].source.stop).not.toHaveBeenCalled();
		expect(t.gains()[2].value).toBeCloseTo(1);
	});

	it("at the default volumes its peaks and three recordings' stay under the limiter", () => {
		const layerGain = 0.5 * 0.5;
		const level = (db: number) => 10 ** (db / 20);
		// scripts/build-ambience-loops.mjs limits a loop to -3 dBFS.
		const recordings = 3 * level(-3) * layerGain;
		for (const { truePeakDb } of PIECE_CANDIDATES)
			expect(level(truePeakDb) * layerGain + recordings).toBeLessThan(level(LIMITER_DB));
	});
});
