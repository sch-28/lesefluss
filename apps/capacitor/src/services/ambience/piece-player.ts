/** The format scripts/piano-segments.mjs writes: segments of 30 s that go on for a margin on both sides. */
export const SEGMENT_SECONDS = 30;
export const MARGIN_SECONDS = 0.25;
/** Whole sample counts for this and its half at 44.1 and 48 kHz. */
export const JOIN_FADE_SECONDS = 0.04;
/** The least notice a start needs to be on time. */
export const LEAD_SECONDS = 0.05;
/** The segment that sounds and the one after it. */
const MAX_HELD = 2;

/** A start closer to a join than this loads both segments first, or the second could come late. */
const TIGHT_START_SECONDS = 2;

const HALF_FADE = JOIN_FADE_SECONDS / 2;

export type PieceDeps = {
	context: BaseAudioContext;
	destination: AudioNode;
	seconds: number;
	segmentCount: number;
	loadSegment: (index: number) => Promise<AudioBuffer>;
	/** The context time before which nothing sounds. */
	notBefore?: number;
	/** The context time at which the first sound comes, told just ahead of it. */
	onStart?: (time: number) => void;
	onEnded: () => void;
	/** A segment did not load. What is scheduled still plays out; `position` tells where to start again. */
	onFail: (err: unknown) => void;
};

export type PiecePlayer = {
	/** Seconds into the piece, to start from there again after a `stop`. */
	position: () => number;
	/** Cuts at once: fade the destination out first. */
	stop: () => void;
};

type Voice = { source: AudioBufferSourceNode; gain: GainNode };

/**
 * Plays one piece from `from` on, segment by segment on the context's own clock, so a suspended
 * context holds it in place. A segment that comes late moves the rest of the piece back.
 */
export function playPiece(deps: PieceDeps, from = 0): PiecePlayer {
	const { context, seconds, segmentCount } = deps;
	const last = segmentCount - 1;
	const onGrid = (time: number) => Math.round(time * context.sampleRate) / context.sampleRate;
	const segmentEnd = (index: number) => (index === last ? seconds : (index + 1) * SEGMENT_SECONDS);

	const wanted = Math.min(Math.max(from, 0), seconds);
	const first = Math.min(Math.floor(wanted / SEGMENT_SECONDS), last);
	// Too close to a join its fade out would run into the fade in.
	const begin = onGrid(Math.max(0, Math.min(wanted, segmentEnd(first) - 2 * JOIN_FADE_SECONDS)));

	const voices = new Set<Voice>();
	let next = first;
	let isLoading = false;
	/** Stopped, or failed: no further segment loads. */
	let isDone = false;
	/** The context time at which position 0 played, or would have. */
	let origin: number | null = null;
	let heardUntil = deps.notBefore ?? 0;
	let floor = begin;
	let ceiling = begin;

	function startTime(position: number) {
		const earliest = context.currentTime + LEAD_SECONDS;
		if (origin !== null && origin + position >= earliest) return onGrid(origin + position);
		const time = onGrid(Math.max(earliest, heardUntil));
		origin = time - position;
		floor = position;
		return time;
	}

	function schedule(index: number, buffer: AudioBuffer) {
		const start = index === first ? begin : index * SEGMENT_SECONDS - HALF_FADE;
		const end = index === last ? seconds : segmentEnd(index) + HALF_FADE;
		const time = startTime(start);
		const endTime = time + end - start;

		const gain = context.createGain();
		if (start > 0) {
			// Until its first event a gain is at 1, and the source may start a sample before that event.
			gain.gain.value = 0;
			gain.gain.setValueAtTime(0, time);
			gain.gain.linearRampToValueAtTime(1, time + JOIN_FADE_SECONDS);
		} else {
			gain.gain.setValueAtTime(1, time);
		}
		if (index !== last) {
			gain.gain.setValueAtTime(1, endTime - JOIN_FADE_SECONDS);
			gain.gain.linearRampToValueAtTime(0, endTime);
		}
		gain.connect(deps.destination);

		const source = context.createBufferSource();
		source.buffer = buffer;
		source.connect(gain);
		// WebKit keeps the MP3 encoder's delay, 25 ms, so the end comes that much later in the buffer.
		const runOn = index === last ? MARGIN_SECONDS : 0;
		source.start(time, start - index * SEGMENT_SECONDS + MARGIN_SECONDS, end - start + runOn);
		const voice = { source, gain };
		voices.add(voice);
		source.onended = () => {
			release(voice);
			if (index === last) deps.onEnded();
			else void fill();
		};
		heardUntil = endTime;
		ceiling = segmentEnd(index);
		if (index === first) deps.onStart?.(time);
	}

	function release(voice: Voice) {
		voice.source.onended = null;
		voice.source.disconnect();
		voice.gain.disconnect();
		// A finished source may outlive its use; its buffer is megabytes.
		voice.source.buffer = null;
		voices.delete(voice);
	}

	async function fill() {
		if (isLoading) return;
		isLoading = true;
		try {
			if (next === first && first < last && segmentEnd(first) - begin < TIGHT_START_SECONDS) {
				const pair = await Promise.all([first, first + 1].map(deps.loadSegment));
				if (!isDone) for (const buffer of pair) schedule(next++, buffer);
			}
			while (!isDone && next <= last && voices.size < MAX_HELD) {
				const buffer = await deps.loadSegment(next);
				if (!isDone) schedule(next++, buffer);
			}
		} catch (err) {
			if (isDone) return;
			isDone = true;
			deps.onFail(err);
		} finally {
			isLoading = false;
		}
	}

	function position() {
		if (origin === null) return begin;
		return Math.min(Math.max(context.currentTime - origin, floor), ceiling);
	}

	void fill();

	return {
		position,
		stop() {
			ceiling = floor = position();
			isDone = true;
			for (const voice of [...voices]) {
				voice.source.stop();
				release(voice);
			}
		},
	};
}
