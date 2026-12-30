import { log } from "@/utils/log";
import { type PiecePlayer, playPiece } from "./piece-player";
import type { PianoPiece } from "./pieces";
import { createPlaylist } from "./playlist";

/** On start, resume, stop and skip; between two pieces there is only a pause. */
export const PIANO_FADE_SECONDS = 1.5;
/** Past the end of a fade, so nothing is cut while still audible. */
export const AFTER_PIANO_FADE_MS = 1550;
export const PAUSE_SECONDS = { min: 2, max: 4 };

export type MusicSource = {
	/** The pieces on the device; the same array until that changes. */
	pieces: () => readonly PianoPiece[];
	subscribe: (listener: () => void) => () => void;
	read: (piece: PianoPiece, offset: number, length: number) => Promise<Uint8Array>;
	/** A stored piece could not be read or decoded. */
	onUnplayable: (piece: PianoPiece) => void;
};

export type PianoState = {
	/** The piece that sounds, or comes next in the pause between two; null while the piano is off. */
	piece: PianoPiece | null;
	/** Stored pieces that did not play since the piano last started. */
	failed: readonly PianoPiece[];
};

/**
 * Keeps its own line: `param.value` is only what was last rendered, so what is set right before
 * the context suspends still reads as the old value after it resumes.
 */
function createFader({ gain }: GainNode, context: AudioContext) {
	let line = { from: 0, to: 0, start: 0, end: 0 };
	const level = (time: number) => {
		if (time >= line.end) return line.to;
		const share = Math.max(0, (time - line.start) / (line.end - line.start));
		return line.from + (line.to - line.from) * share;
	};
	return (to: number, seconds = 0, from = level(context.currentTime), at = context.currentTime) => {
		line = { from, to, start: at, end: at + seconds };
		gain.cancelScheduledValues(context.currentTime);
		gain.setValueAtTime(from, context.currentTime);
		gain.setValueAtTime(from, at);
		gain.linearRampToValueAtTime(to, at + seconds);
	};
}

type PianoDeps = { music: MusicSource; random: () => number; onChange: () => void };

/** The piano layer's sound: one piece after another. The place is kept while it is closed. */
export function createPiano({ music, random, onChange }: PianoDeps) {
	const playlist = createPlaylist(random);
	const broken = new Set<PianoPiece>();
	let pieces = music.pieces();
	let output: {
		context: AudioContext;
		fade: GainNode;
		fadeTo: ReturnType<typeof createFader>;
	} | null = null;
	let player: PiecePlayer | null = null;
	/** When the player's first note is due; null until it is loaded. */
	let soundsAt: number | null = null;
	/** The player fades out for the playlist's piece to follow. */
	let isOutgoing = false;
	let changing: ReturnType<typeof setTimeout> | null = null;
	/** `held`: the context is about to be suspended. `leaving`: fading out for `close`. */
	let silenced: "held" | "leaving" | null = null;
	let hasStarted = false;

	const available = () => pieces.filter((piece) => !broken.has(piece));

	function cancelChange() {
		if (changing !== null) clearTimeout(changing);
		changing = null;
	}

	async function loadSegment(piece: PianoPiece, index: number, context: AudioContext) {
		const { offset, bytes } = piece.segments[index];
		const data = await music.read(piece, offset, bytes);
		if (data.length !== bytes) throw new Error(`segment ${index} is cut short`);
		return context.decodeAudioData(new Uint8Array(data).buffer);
	}

	function begin({ isFadedIn = false, pause = 0 } = {}) {
		if (!output) return;
		const { context, fade, fadeTo } = output;
		const place = playlist.place(available());
		if (!place) {
			hasStarted = false;
			return onChange();
		}
		const { piece, offset } = place;
		soundsAt = null;
		player = playPiece(
			{
				context,
				destination: fade,
				seconds: piece.seconds,
				segmentCount: piece.segments.length,
				loadSegment: (index) => loadSegment(piece, index, context),
				notBefore: context.currentTime + pause,
				onStart(time) {
					hasStarted = true;
					soundsAt = time;
					onChange();
					if (silenced) return;
					if (isFadedIn) fadeTo(1, PIANO_FADE_SECONDS, 0, time);
					else fadeTo(1, 0, 1);
				},
				onEnded() {
					if (isOutgoing) return;
					player = null;
					if (silenced === "leaving") return;
					playlist.next(available());
					const { min, max } = PAUSE_SECONDS;
					begin({ pause: min + random() * (max - min) });
				},
				onFail(err) {
					log.warn("ambience", `${piece.id} did not play:`, err);
					broken.add(piece);
					music.onUnplayable(piece);
					if (!isOutgoing && silenced !== "leaving") moveOn();
					onChange();
				},
			},
			offset,
		);
		onChange();
	}

	function stopPlayer() {
		cancelChange();
		player?.stop();
		player = null;
		isOutgoing = false;
	}

	/** Fades out what plays, then begins at the playlist's place. */
	function change() {
		if (!output || changing !== null) return;
		const isAudible = player && soundsAt !== null && soundsAt <= output.context.currentTime;
		if (!isAudible) {
			stopPlayer();
			return begin({ isFadedIn: !hasStarted });
		}
		isOutgoing = true;
		output.fadeTo(0, PIANO_FADE_SECONDS);
		changing = setTimeout(() => {
			stopPlayer();
			begin();
		}, AFTER_PIANO_FADE_MS);
	}

	function moveOn() {
		playlist.next(available());
		change();
	}

	const hasLostPiece = () => {
		const piece = playlist.piece();
		return !piece || !available().includes(piece);
	};

	music.subscribe(() => {
		if (music.pieces() === pieces) return;
		pieces = music.pieces();
		for (const piece of broken) if (!pieces.includes(piece)) broken.delete(piece);
		if (!output || silenced === "leaving") return;
		if (!player) begin({ isFadedIn: true });
		else if (hasLostPiece()) moveOn();
		onChange();
	});

	return {
		status() {
			if (pieces.length === 0) return "not-downloaded";
			if (available().length === 0) return "failed";
			return hasStarted ? "playing" : "loading";
		},
		state: (): PianoState => ({ piece: output && playlist.piece(), failed: [...broken] }),
		open(context: AudioContext, destination: AudioNode) {
			broken.clear();
			const fade = context.createGain();
			fade.gain.value = 0;
			fade.connect(destination);
			output = { context, fade, fadeTo: createFader(fade, context) };
			begin({ isFadedIn: true });
		},
		/** Stops at once and lets go of every node: `leave` first. */
		close() {
			if (player && !isOutgoing && silenced !== "leaving") playlist.keepOffset(player.position());
			stopPlayer();
			output?.fade.disconnect();
			output = null;
			silenced = null;
			hasStarted = false;
		},
		/** Fades out. The place is the one at this moment, so the faded notes are heard again. */
		leave() {
			if (!output) return;
			if (player && !isOutgoing) playlist.keepOffset(player.position());
			cancelChange();
			silenced = "leaving";
			output.fadeTo(0, PIANO_FADE_SECONDS);
		},
		/** The context is suspended with the sound in place; call it once nothing is audible. */
		hold() {
			if (!output) return;
			silenced = "held";
			output.fadeTo(0);
		},
		/** Back from `hold` or `leave`. */
		stay() {
			if (!output) return;
			silenced = null;
			if (player && !isOutgoing && !hasLostPiece()) {
				return output.fadeTo(1, PIANO_FADE_SECONDS);
			}
			if (player) change();
			else begin({ isFadedIn: true });
		},
		skip() {
			if (!output || !playlist.piece()) return;
			moveOn();
			onChange();
		},
	};
}
