import type { AmbienceLayerId } from "@lesefluss/core";
import { log } from "@/utils/log";
import { getMusicState, recheckPiece, subscribeMusic } from "./music";
import { readPieceRange } from "./music-store";
import { NOISE_SECONDS, noiseLoop } from "./noise";
import { AFTER_PIANO_FADE_MS, createPiano, type MusicSource, type PianoState } from "./piano";
import { type AmbiencePlan, isMusic, isNoise, type LayerTarget } from "./plan";
import { ramp } from "./ramp";
import { AMBIENCE_SOUNDS, ambienceSoundUrl } from "./sounds";

export type LayerStatus =
	| "loading"
	| "playing"
	| "needs-connection"
	| "failed"
	/** No piece on the device: silent until the reader downloads one. */
	| "not-downloaded";
export type LayerStatuses = Readonly<Partial<Record<AmbienceLayerId, LayerStatus>>>;

export type AmbienceEngine = {
	/** Moves to the plan with short fades; the same plan again changes nothing. */
	apply: (plan: AmbiencePlan) => void;
	/** Loads the layers that failed once more. */
	retry: () => void;
	/** Fades to the next piano piece. */
	skip: () => void;
};

export type EngineDeps = {
	createContext: () => AudioContext;
	fetchFile: (url: string, signal: AbortSignal) => Promise<ArrayBuffer>;
	/** Runs `resume` on every tap or key until cancelled; a page may not start sound before one. */
	onGesture: (resume: () => void) => () => void;
	onStatus: (statuses: LayerStatuses, piano: PianoState, isWaitingForTap?: boolean) => void;
	music: MusicSource;
	random?: () => number;
};

export type CreateEngine = (onStatus: EngineDeps["onStatus"]) => AmbienceEngine;

export const FADE_SECONDS = 0.25;
/** For a mix that starts with its book, not by a tap. */
export const GENTLE_FADE_SECONDS = 2;
/** A start that a tap allowed is running well before this; one still pending waits for a tap. */
export const TAP_WAIT_MS = 500;
/** Past the end of a fade, so nothing is cut while still audible. */
export const AFTER_FADE_MS = 300;
export const LIMITER_DB = -3;

/** The file could not be reached at all, as opposed to a broken file. */
export class ConnectionError extends Error {}

type Layer = {
	status: LayerStatus;
	volume: number;
	/** Seconds its first fade takes, whenever its sound has loaded. */
	fadeIn: number;
	gain: GainNode;
	source: AudioBufferSourceNode | null;
	abort: AbortController;
	leaving: ReturnType<typeof setTimeout> | null;
};

type Loop = { buffer: AudioBuffer; start: number; end: number };

const hasFailed = (layer: Layer) =>
	layer.status === "needs-connection" || layer.status === "failed";

export function createAmbienceEngine(deps: EngineDeps): AmbienceEngine {
	let graph: { context: AudioContext; master: GainNode } | null = null;
	let current: AmbiencePlan = { mode: "released", master: 0, layers: [] };
	let settling: ReturnType<typeof setTimeout> | null = null;
	let cancelGesture: (() => void) | null = null;
	let tapWait: ReturnType<typeof setTimeout> | null = null;
	let isWaitingForTap = false;
	const layers = new Map<AmbienceLayerId, Layer>();
	const piano = createPiano({
		music: deps.music,
		random: deps.random ?? Math.random,
		onChange() {
			const layer = layers.get("piano");
			if (!layer) return;
			layer.status = piano.status();
			publish();
		},
	});

	const publish = () =>
		deps.onStatus(
			Object.fromEntries(
				[...layers].filter(([, l]) => l.leaving === null).map(([id, l]) => [id, l.status]),
			),
			piano.state(),
			isWaitingForTap,
		);

	const fade = (gain: GainNode, value: number, context: AudioContext, seconds = FADE_SECONDS) =>
		ramp(gain.gain, value, context, seconds);

	function openGraph() {
		const context = deps.createContext();
		const limiter = context.createDynamicsCompressor();
		limiter.threshold.value = LIMITER_DB;
		limiter.knee.value = 0;
		limiter.ratio.value = 20;
		limiter.attack.value = 0.003;
		const master = context.createGain();
		master.gain.value = 0;
		master.connect(limiter);
		limiter.connect(context.destination);
		return { context, master };
	}

	function stopWaiting() {
		cancelGesture?.();
		cancelGesture = null;
		if (tapWait !== null) clearTimeout(tapWait);
		tapWait = null;
		if (!isWaitingForTap) return;
		isWaitingForTap = false;
		publish();
	}

	function resume(context: AudioContext) {
		stopWaiting();
		const isRunning = context.state === "running";
		const attempt = () => context.resume().then(stopWaiting, () => {});
		// Also while "running": a suspend may still be under way.
		void attempt();
		if (isRunning) return;
		// Without a gesture the attempt stays pending for good, and Escape is a key but no gesture.
		cancelGesture = deps.onGesture(() => {
			if (current.mode === "playing") void attempt();
		});
		tapWait = setTimeout(() => {
			tapWait = null;
			isWaitingForTap = true;
			publish();
		}, TAP_WAIT_MS);
	}

	async function loadLoop(id: AmbienceLayerId, context: AudioContext, signal: AbortSignal) {
		if (isNoise(id)) {
			const samples = noiseLoop(id, context.sampleRate);
			const buffer = context.createBuffer(1, samples.length, context.sampleRate);
			buffer.copyToChannel(samples, 0);
			return { buffer, start: 0, end: NOISE_SECONDS };
		}
		const sound = AMBIENCE_SOUNDS.find((s) => s.id === id);
		if (!sound) throw new Error(`no recording for ${id}`);
		const file = await deps.fetchFile(ambienceSoundUrl(sound), signal);
		const buffer = await context.decodeAudioData(file);
		return { buffer, start: sound.loopStart, end: sound.loopEnd };
	}

	function play(layer: Layer, { buffer, start, end }: Loop, context: AudioContext) {
		const source = context.createBufferSource();
		source.buffer = buffer;
		source.loop = true;
		source.loopStart = start;
		source.loopEnd = end;
		source.connect(layer.gain);
		source.start(0, start);
		layer.source = source;
		layer.status = "playing";
		if (layer.leaving === null) fade(layer.gain, layer.volume, context, layer.fadeIn);
	}

	function add(
		{ id, volume }: LayerTarget,
		{ context, master }: NonNullable<typeof graph>,
		fadeIn: number,
	) {
		const gain = context.createGain();
		gain.gain.value = 0;
		gain.connect(master);
		const abort = new AbortController();
		const layer: Layer = {
			status: "loading",
			volume,
			fadeIn,
			gain,
			source: null,
			abort,
			leaving: null,
		};
		layers.set(id, layer);
		if (isMusic(id)) {
			fade(gain, volume, context, fadeIn);
			piano.open(context, gain);
			return;
		}
		loadLoop(id, context, abort.signal)
			.then((loop) => {
				if (layers.get(id) === layer) play(layer, loop, context);
			})
			.catch((err) => {
				if (layers.get(id) !== layer) return;
				log.warn("ambience", `${id} did not load:`, err);
				layer.status = err instanceof ConnectionError ? "needs-connection" : "failed";
			})
			.finally(() => {
				if (layers.get(id) === layer) publish();
			});
	}

	function drop(id: AmbienceLayerId, layer: Layer) {
		if (layer.leaving !== null) clearTimeout(layer.leaving);
		layer.abort.abort();
		if (isMusic(id)) piano.close();
		layer.source?.stop();
		layer.source?.disconnect();
		layer.gain.disconnect();
		layers.delete(id);
	}

	function leave(id: AmbienceLayerId, layer: Layer, context: AudioContext) {
		if (layer.status !== "playing") return drop(id, layer);
		if (layer.leaving !== null) return;
		if (isMusic(id)) piano.leave();
		else fade(layer.gain, 0, context);
		layer.leaving = setTimeout(
			() => {
				drop(id, layer);
				publish();
			},
			isMusic(id) ? AFTER_PIANO_FADE_MS : AFTER_FADE_MS,
		);
	}

	function keep(id: AmbienceLayerId, layer: Layer, volume: number, context: AudioContext) {
		const isReturning = layer.leaving !== null;
		if (layer.leaving !== null) clearTimeout(layer.leaving);
		layer.leaving = null;
		if (isReturning && isMusic(id)) piano.stay();
		if (!isReturning && layer.volume === volume) return;
		layer.volume = volume;
		if (layer.status === "playing" || isMusic(id)) fade(layer.gain, volume, context);
	}

	function reconcile({ layers: targets, isGentle }: AmbiencePlan, open: NonNullable<typeof graph>) {
		const wanted = new Set(targets.map((t) => t.id));
		for (const [id, layer] of [...layers]) if (!wanted.has(id)) leave(id, layer, open.context);
		for (const target of targets) {
			const layer = layers.get(target.id);
			if (layer) keep(target.id, layer, target.volume, open.context);
			else add(target, open, isGentle ? GENTLE_FADE_SECONDS : FADE_SECONDS);
		}
	}

	function dropFailed() {
		for (const [id, layer] of [...layers]) if (hasFailed(layer)) drop(id, layer);
	}

	function release() {
		for (const [id, layer] of [...layers]) drop(id, layer);
		void graph?.context.close().catch(() => {});
		graph = null;
		publish();
	}

	function start(plan: AmbiencePlan) {
		if (settling !== null) clearTimeout(settling);
		settling = null;
		const isStart = current.mode !== "playing";
		graph ??= openGraph();
		if (isStart) {
			resume(graph.context);
			dropFailed();
			if (layers.get("piano")?.leaving === null) piano.stay();
		}
		if (isStart || plan.master !== current.master) fade(graph.master, plan.master, graph.context);
		reconcile(plan, graph);
		publish();
	}

	function silence(mode: "held" | "released") {
		if (!graph || mode === current.mode) return;
		stopWaiting();
		if (settling !== null) clearTimeout(settling);
		const { context, master } = graph;
		const isStop = mode === "released" && current.mode === "playing";
		if (isStop) for (const [id, layer] of [...layers]) leave(id, layer, context);
		else if (mode === "held") fade(master, 0, context);
		// The piano may still be fading out when everything else is gone.
		const isLong = isStop && layers.has("piano");
		settling = setTimeout(
			() => {
				settling = null;
				if (mode === "released") return release();
				if (layers.get("piano")?.leaving === null) piano.hold();
				void context.suspend().catch(() => {});
			},
			isLong ? AFTER_PIANO_FADE_MS : AFTER_FADE_MS,
		);
	}

	return {
		skip() {
			if (current.mode === "playing" && layers.get("piano")?.leaving === null) piano.skip();
		},
		apply(plan) {
			if (plan.mode === "playing") start(plan);
			else silence(plan.mode);
			current = plan;
		},
		retry() {
			if (current.mode !== "playing" || !graph) return;
			dropFailed();
			reconcile(current, graph);
			publish();
		},
	};
}

const GESTURES = ["pointerup", "keydown"] as const;

/** The engine on the page's own audio, network and gestures. */
export const createBrowserEngine: CreateEngine = (onStatus) =>
	createAmbienceEngine({
		createContext: () => new AudioContext({ latencyHint: "playback" }),
		async fetchFile(url, signal) {
			const response = await fetch(url, { signal }).catch((err) => {
				throw new ConnectionError(String(err));
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			return response.arrayBuffer();
		},
		onGesture(resume) {
			for (const type of GESTURES) window.addEventListener(type, resume, true);
			return () => {
				for (const type of GESTURES) window.removeEventListener(type, resume, true);
			};
		},
		onStatus,
		music: {
			pieces: () => getMusicState().pieces,
			subscribe: subscribeMusic,
			read: readPieceRange,
			onUnplayable: (piece) => void recheckPiece(piece),
		},
	});
