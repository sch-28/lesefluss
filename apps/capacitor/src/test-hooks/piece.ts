import { createAmbienceEngine, type LayerStatuses } from "../services/ambience/engine";
import {
	LEAD_SECONDS,
	type PieceDeps,
	playPiece,
	SEGMENT_SECONDS,
} from "../services/ambience/piece-player";

/**
 * Dev-only: plays and measures a piano piece as segments (LESE-435.1). No app code imports it;
 * scripts/piano-spike.mjs loads it by URL from the dev server and calls `window.__lesefluss_e2e_piece`.
 */

type Piece = {
	seconds: number;
	segments: Array<{ offset: number; bytes: number }>;
	file: ArrayBuffer;
};
type DecodeLog = { decodeMs: number[]; alive: () => number; loaded: Set<number> };

/** Seconds on both sides of a join that count as the join. */
const JOIN_WINDOW = 0.05;
/** The most samples looked for: a decoder that keeps the encoder's delay comes 1105 late at 44.1 kHz. */
const MAX_SHIFT = 2000;
/** Samples compared to find a lag. */
const LAG_WINDOW = 8192;
const RECORDER = `registerProcessor("tape", class extends AudioWorkletProcessor {
	process([input]) {
		this.port.postMessage({ frame: currentFrame, samples: input[0]?.slice() ?? new Float32Array(128) });
		return true;
	}
})`;

/** Newer than the app's own `lib`. */
const { WeakRef: Weak } = window as unknown as {
	WeakRef: new <T>(value: T) => { deref: () => T | undefined };
};

const db = (power: number) => 10 * Math.log10(power);
const round = (value: number, digits = 2) => Number(value.toFixed(digits));

async function until(isTrue: () => boolean) {
	while (!isTrue()) await new Promise((done) => setTimeout(done, 5));
}

async function loadPiece(dir: string): Promise<Piece> {
	const piece = await (await fetch(`${dir}piece.json`)).json();
	return { ...piece, file: await (await fetch(`${dir}piece.mp3`)).arrayBuffer() };
}

async function loadSamples(url: string, context: BaseAudioContext) {
	const buffer = await context.decodeAudioData(await (await fetch(url)).arrayBuffer());
	return buffer.getChannelData(0);
}

function decoder(piece: Piece, context: BaseAudioContext, delay?: (index: number) => number) {
	const refs: Array<InstanceType<typeof Weak<AudioBuffer>>> = [];
	const log: DecodeLog = {
		decodeMs: [],
		loaded: new Set(),
		alive: () => refs.filter((ref) => ref.deref()).length,
	};
	const loadSegment = async (index: number) => {
		const { offset, bytes } = piece.segments[index];
		const started = performance.now();
		const buffer = await context.decodeAudioData(piece.file.slice(offset, offset + bytes));
		log.decodeMs.push(round(performance.now() - started, 1));
		if (delay) await new Promise((done) => setTimeout(done, delay(index)));
		refs.push(new Weak(buffer));
		log.loaded.add(index);
		return buffer;
	};
	return { log, loadSegment };
}

/** The samples `heard` lags behind `reference` around sample `at`, if position 0 is due at `origin`. */
function lagAt(heard: Float32Array, reference: Float32Array, at: number, origin = 0) {
	let best = { lag: 0, likeness: Number.NEGATIVE_INFINITY };
	for (let lag = -MAX_SHIFT; lag <= MAX_SHIFT; lag++) {
		let product = 0;
		let a = 0;
		let b = 0;
		for (let i = at; i < at + LAG_WINDOW; i++) {
			const x = heard[origin + i + lag] ?? 0;
			const wanted = reference[i] ?? 0;
			product += x * wanted;
			a += x * x;
			b += wanted * wanted;
		}
		const likeness = product / Math.sqrt(a * b);
		if (likeness > best.likeness) best = { lag, likeness };
	}
	return best;
}

const segmentCount = (seconds: number) => Math.max(1, Math.ceil((seconds - 1) / SEGMENT_SECONDS));

/** The samples each segment comes later than the player's clock says; all alike when no join slips. */
function segmentLags(
	heard: Float32Array,
	reference: Float32Array,
	rate: number,
	/** Per segment, the sample of `heard` at which position 0 is due, and the position to look at. */
	due: Iterable<{ index: number; origin: number; at: number }>,
) {
	return [...due].map(({ index, origin, at }) => {
		const from = Math.round(at * rate);
		const { lag, likeness } = lagAt(heard, reference, from, origin);
		return { index, lag, likeness: round(likeness, 5) };
	});
}

/** `subarray` alone would count a negative start from the end. */
function startingAt(samples: Float32Array, start: number) {
	if (start < 0) throw new Error(`the sound starts ${-start} samples before the recording`);
	return samples.subarray(start);
}

/** What is left when the reference is taken away: at the joins, and everywhere else. */
function compare(
	heard: Float32Array,
	reference: Float32Array,
	rate: number,
	seconds: number,
	origin: number,
	unsegmentedPiece?: Float32Array,
) {
	const count = segmentCount(seconds);
	const due = Array.from({ length: count }, (_, index) => {
		const start = index * SEGMENT_SECONDS;
		return { index, origin, at: (start + Math.min(start + SEGMENT_SECONDS, seconds)) / 2 };
	});
	const lags = segmentLags(heard, reference, rate, due);
	const shifted = startingAt(heard, origin + lags[0].lag);

	const middle = Math.round((seconds / 2) * rate);
	const unsegmented =
		unsegmentedPiece &&
		startingAt(unsegmentedPiece, lagAt(unsegmentedPiece, reference, middle).lag);

	const powers = (from: number, to: number, samples = shifted) => {
		let rest = 0;
		let signal = 0;
		for (let i = Math.round(from * rate); i < Math.round(to * rate); i++) {
			const wanted = reference[i] ?? 0;
			rest += ((samples[i] ?? 0) - wanted) ** 2;
			signal += wanted ** 2;
		}
		return { rest, signal, size: Math.round(to * rate) - Math.round(from * rate) };
	};
	const joinTimes = Array.from({ length: count - 1 }, (_, i) => (i + 1) * SEGMENT_SECONDS);
	const joins = joinTimes.map((time) => powers(time - JOIN_WINDOW, time + JOIN_WINDOW));
	const windows: number[] = [];
	const worst: Array<{ at: number; overUnsegmentedDb: number }> = [];
	const inside = { rest: 0, size: 0 };
	for (let from = JOIN_WINDOW; from + 2 * JOIN_WINDOW < seconds; from += 2 * JOIN_WINDOW) {
		if (joinTimes.some((time) => Math.abs(from + JOIN_WINDOW - time) < 2 * JOIN_WINDOW)) continue;
		const { rest, size } = powers(from, from + 2 * JOIN_WINDOW);
		windows.push(db(rest / size));
		if (unsegmented) {
			const plain = powers(from, from + 2 * JOIN_WINDOW, unsegmented).rest;
			if (plain > 0) worst.push({ at: round(from), overUnsegmentedDb: round(db(rest / plain)) });
		}
		inside.rest += rest;
		inside.size += size;
	}
	windows.sort((a, b) => a - b);
	worst.sort((a, b) => b.overUnsegmentedDb - a.overUnsegmentedDb);
	const insideDb = db(inside.rest / inside.size);
	// The second right around each join holds much the same music as the join.
	const around = joinTimes.map((time) => {
		const [before, after] = [
			powers(time - 0.5, time - JOIN_WINDOW),
			powers(time + JOIN_WINDOW, time + 0.5),
		];
		return db((before.rest + after.rest) / (before.size + after.size));
	});
	const whole = powers(0, seconds);
	return {
		rate,
		segmentLagSamples: lags.map(({ lag }) => lag),
		lagAtEnd: lagAt(heard, reference, Math.round(seconds * rate) - LAG_WINDOW, origin),
		signalDb: round(db(whole.signal / whole.size)),
		insideDb: round(insideDb),
		insideP99Db: round(windows[Math.floor(windows.length * 0.99)]),
		joinDb: joins.map((join) => round(db(join.rest / join.size))),
		joinMinusInsideDb: joins.map((join) => round(db(join.rest / join.size) - insideDb)),
		joinMinusUnsegmentedDb:
			unsegmented &&
			joins.map((join, i) => {
				const from = joinTimes[i] - JOIN_WINDOW;
				return round(db(join.rest / powers(from, from + 2 * JOIN_WINDOW, unsegmented).rest));
			}),
		insideUnsegmentedDb:
			unsegmented && round(db(powers(0, seconds, unsegmented).rest / whole.size)),
		worst: worst.slice(0, 5),
		joinMinusAroundDb: joins.map((join, i) => round(db(join.rest / join.size) - around[i])),
	};
}

/** Offline at full speed: rendering waits after each join until the next segment is scheduled. */
async function render(dir: string, rate: number) {
	const piece = await loadPiece(dir);
	const context = new OfflineAudioContext(1, Math.ceil((piece.seconds + 1) * rate), rate);
	const reference = await loadSamples(`${dir}reference.wav`, context);
	// The same encoder over the whole piece in one go: what a join's window sounds like without a join.
	const unsegmented = await loadSamples(`${dir}unsegmented.mp3`, context);
	const { log, loadSegment } = decoder(piece, context);
	const count = piece.segments.length;
	let hasEnded = false;
	let failure: unknown = null;
	playPiece({
		context,
		destination: context.destination,
		seconds: piece.seconds,
		segmentCount: count,
		loadSegment,
		onEnded: () => {
			hasEnded = true;
		},
		onFail: (err) => {
			failure = err;
		},
	});
	for (let index = 1; index < count; index++) {
		void context.suspend(index * SEGMENT_SECONDS + 1).then(async () => {
			await until(() => failure !== null || log.loaded.has(Math.min(index + 1, count - 1)));
			void context.resume();
		});
	}
	await until(() => failure !== null || log.loaded.has(Math.min(1, count - 1)));
	const heard = (await context.startRendering()).getChannelData(0);
	await until(() => failure !== null || hasEnded);
	if (failure) throw failure;
	const result = compare(
		heard,
		reference,
		rate,
		piece.seconds,
		Math.round(LEAD_SECONDS * rate),
		unsegmented,
	);
	const end = Math.ceil((LEAD_SECONDS + piece.seconds) * rate);
	return {
		...result,
		seconds: piece.seconds,
		isSilentAfterEnd: heard.subarray(end + 1).every((v) => v === 0),
	};
}

type PlayOptions = {
	from?: number;
	/** Seconds into playback at which the context is suspended for 3 s. */
	suspendAt?: number[];
	/** Milliseconds a segment is held back after decoding. */
	delay?: Record<number, number>;
	/** Seconds into the piece at which to stop. */
	until?: number;
	isMuted?: boolean;
	/** Ambient sounds from the app's own engine, in the same context. */
	withRain?: boolean;
	isMeasured?: boolean;
};

/** In real time, recorded sample by sample from the player's output. */
async function play(dir: string, options: PlayOptions = {}) {
	const piece = await loadPiece(dir);
	const context = new AudioContext({ latencyHint: "playback" });
	await context.resume();
	const output = context.createGain();
	output.gain.value = options.isMuted ? 0 : 1;
	output.connect(context.destination);
	const chunks: Array<{ frame: number; samples: Float32Array }> = [];
	const bus = context.createGain();
	bus.connect(output);
	if (options.isMeasured !== false) {
		const url = URL.createObjectURL(new Blob([RECORDER], { type: "text/javascript" }));
		await context.audioWorklet.addModule(url);
		const tape = new AudioWorkletNode(context, "tape", {
			channelCount: 1,
			channelCountMode: "explicit",
		});
		tape.port.onmessage = ({ data }) => chunks.push(data);
		bus.connect(tape);
		tape.connect(context.destination);
	}
	let ambience: LayerStatuses = {};
	if (options.withRain) {
		createAmbienceEngine({
			createContext: () => context,
			fetchFile: async (url, signal) => (await fetch(url, { signal })).arrayBuffer(),
			onGesture: () => () => {},
			onStatus: (statuses) => {
				ambience = statuses;
			},
			music: {
				pieces: () => [],
				subscribe: () => () => {},
				read: async () => new Uint8Array(),
				onUnplayable: () => {},
			},
		}).apply({ mode: "playing", master: 0.5, layers: [{ id: "rain", volume: 0.5 }] });
	}

	const { log, loadSegment } = decoder(piece, context, (index) => options.delay?.[index] ?? 0);
	const gc = (window as unknown as { gc?: () => void }).gc;
	const suspends: Array<{ before: number; after: number; contextMoved: number }> = [];
	let maxAlive = 0;
	let hasEnded = false;
	let failure: unknown = null;
	const deps: PieceDeps = {
		context,
		destination: bus,
		seconds: piece.seconds,
		segmentCount: piece.segments.length,
		loadSegment,
		onEnded: () => {
			hasEnded = true;
		},
		onFail: (err) => {
			failure = err;
		},
	};
	const player = playPiece(deps, options.from);
	const origins = new Map<number, { time: number; at: number }>();
	const pending = [...(options.suspendAt ?? [])];
	const startedAt = context.currentTime;
	const wallStart = performance.now();
	const status = () => ({
		position: round(player.position(), 3),
		contextState: context.state,
		ambience,
		alive: log.alive(),
		decodeMs: log.decodeMs,
		hasEnded,
		failure: failure && String(failure),
	});
	hook.status = status;
	const end = options.until ?? Number.POSITIVE_INFINITY;
	while (!hasEnded && !failure && player.position() < end) {
		await new Promise((done) => setTimeout(done, 500));
		gc?.();
		maxAlive = Math.max(maxAlive, log.alive());
		const position = player.position();
		const index = Math.floor(position / SEGMENT_SECONDS);
		if (position % SEGMENT_SECONDS > 5 && !origins.has(index)) {
			origins.set(index, { time: context.currentTime - position, at: position });
		}
		if (pending.length > 0 && context.currentTime - startedAt >= pending[0]) {
			pending.shift();
			await context.suspend();
			const [before, time] = [player.position(), context.currentTime];
			await new Promise((done) => setTimeout(done, 3000));
			suspends.push({
				before: round(before, 4),
				after: round(player.position(), 4),
				contextMoved: context.currentTime - time,
			});
			await context.resume();
		}
	}
	if (failure) throw failure;
	const result = {
		wallSeconds: round((performance.now() - wallStart) / 1000),
		contextSeconds: round(context.currentTime - startedAt),
		endPosition: player.position(),
		decodeMs: log.decodeMs,
		maxAliveBuffers: gc ? maxAlive : "no gc() here",
		suspends,
	};
	player.stop();
	const { sampleRate: rate } = context;
	const first = chunks[0]?.frame ?? 0;
	// In order, not by label: Chromium's worklet at times reads the clock a block late (565, 566, 566, 568).
	const heard = new Float32Array(chunks.length * 128);
	for (const [i, { samples }] of chunks.entries()) heard.set(samples, i * 128);
	const unrecordedBlocks = ((chunks.at(-1)?.frame ?? 0) - first) / 128 + 1 - chunks.length;
	const reference = chunks.length > 0 ? await loadSamples(`${dir}reference.wav`, context) : null;
	const unsegmented = reference ? await loadSamples(`${dir}unsegmented.mp3`, context) : undefined;
	await context.close();
	if (!reference) return result;
	const due = [...origins].map(([index, { time, at }]) => {
		return { index, at, origin: Math.round(time * rate) - first };
	});
	const isWhole = !options.from && !options.until && !options.delay;
	return {
		...result,
		rate,
		unrecordedBlocks,
		segments: segmentLags(heard, reference, rate, due),
		gaps: options.delay ? silences(heard, rate) : undefined,
		...(isWhole && compare(heard, reference, rate, piece.seconds, due[0].origin, unsegmented)),
	};
}

/** Stretches of digital silence longer than 50 ms, in seconds. */
function silences(heard: Float32Array, rate: number) {
	const found: Array<{ from: number; seconds: number }> = [];
	let start = 0;
	for (let i = 0; i <= heard.length; i++) {
		if (i < heard.length && heard[i] === 0) continue;
		if (i - start > rate / 20) {
			found.push({ from: round(start / rate, 3), seconds: round((i - start) / rate, 3) });
		}
		start = i + 1;
	}
	return found;
}

const hook = {
	render,
	play,
	status: (): unknown => null,
};

(window as unknown as { __lesefluss_e2e_piece?: typeof hook }).__lesefluss_e2e_piece = hook;
