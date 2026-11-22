import { clampWord } from "../../pages/reader/external-position";
import { registerPositionFlush } from "../../services/position-flush";
import type { SaveSource } from "../../test-hooks/reader";
import { afterThreeFrames } from "./input-frames";
import { type AfterInputFrames, createIntent, type ScrollVerdict } from "./intent";
import {
	createBrowseDetectors,
	type MoveVoice,
	type ReadingStreak,
	type RsvpOwner,
	type VoiceOwner,
} from "./owners";
import type { SaveWriter } from "./save-writer";

/** The reader's word and where its line sits, in px from the viewport top. Only the word is saved. */
export type KeptWord = { word: number; offsetPx: number };

/** What a layout gives the controller; it reports input, never a position of its own accord. */
export type PositionView = {
	/** Where the reader is now: the first visible word and its line's offset. */
	sample(): KeptWord | null;
	/** The current offset of `word`'s line, or null when it is not laid out. */
	offsetOf(word: number): number | null;
	/** Shows `kept`; returns the scroll top it aims at, or null when it scrolls nothing. */
	seek(kept: KeptWord): number | null;
};

export type PositionListener = (word: number, source: SaveSource) => void;

/**
 * Browse starting and ending. `resumed` is the reader settling into reading
 * at the browsed spot, with the streak read there; `navigate` a committed move
 * that ended browse.
 */
export type BrowseEvent =
	| { kind: "enter"; anchor: number }
	| {
			kind: "leave";
			anchor: number;
			word: number;
			how: "back" | "read" | "resumed" | "navigate";
			streak: ReadingStreak | null;
	  };

export type PositionController = {
	/** The position: the browse anchor while browsing, else the kept word. */
	word(): number;
	/** The word the view shows and re-seeks after a relayout. */
	kept(): KeptWord;
	/** The saved word the view left to browse, or null when not browsing. */
	browseAnchor(): KeptWord | null;
	/** One mount of a layout; a detach from an earlier mount is ignored. */
	attach(view: PositionView): () => void;
	press(): void;
	release(): void;
	wheel(): void;
	key(): void;
	scroll(): void;
	scrollEnd(top: number): void;
	/** The user turned a page: the new page's first word settles like the end of a scroll. */
	turn(): void;
	/** A move the reader commits to (a chapter picked, a word tapped): shows its word at the top and saves it. */
	navigate(word: number, source: SaveSource): void;
	/** A newer position from another device: while browsing it moves only the anchor, the view stays. */
	adopt(word: number): void;
	/** A search, contents or link jump: browses there, saving nothing until the reader reads there. */
	jump(word: number): void;
	/** Ends browse at the anchor; nothing is saved. */
	back(): void;
	/** Ends browse at the view's word and saves it. */
	readFromHere(): void;
	rsvp(): RsvpOwner;
	voice(moveVoice: MoveVoice): VoiceOwner;
	/** Whose playback holds the position: RSVP while it is on screen, the voice while it speaks. */
	playback(): "rsvp" | "voice" | null;
	/** Fonts, size, column or content changed: re-show the kept word, never re-sample it. */
	relayout(): void;
	subscribe(listener: PositionListener): () => void;
	onBrowse(listener: (event: BrowseEvent) => void): () => void;
	/** Saves a word RSVP or the voice holds back for its cadence, then waits for the writer. */
	flush(): Promise<boolean>;
	dispose(): Promise<void>;
};

/** RSVP's and the voice's save cadence, the legacy reader's 2 s RSVP throttle. */
export const OWNER_SAVE_MS = 2000;

const SHIFT_TOLERANCE_PX = 1;

type Owner =
	| { kind: "view" }
	| { kind: "rsvp"; token: number }
	| {
			kind: "voice";
			token: number;
			playing: boolean;
			detached: boolean;
			moveVoice: MoveVoice;
	  };

type Browse = { anchor: KeptWord; byVoice: boolean };

const VIEW: Owner = { kind: "view" };

/**
 * The position changes only at explicit user navigation (KOReader's rule,
 * TASK-206), and only by its owner (reader-position-design §10). Owned per
 * book outside the component lifecycle, so a remount attaches a new view to
 * the same kept word.
 */
export function createPositionController(options: {
	word: number;
	wordCount: number;
	writer: SaveWriter;
	now?: () => number;
	afterInputFrames?: AfterInputFrames;
}): PositionController {
	const { wordCount, writer } = options;
	const now = options.now ?? Date.now;
	const intent = createIntent(now, options.afterInputFrames ?? afterThreeFrames);
	const detectors = createBrowseDetectors(now);
	const listeners = new Set<PositionListener>();
	const browseListeners = new Set<(event: BrowseEvent) => void>();
	let kept: KeptWord = { word: clampWord(options.word, wordCount), offsetPx: 0 };
	let browse: Browse | null = null;
	let owner: Owner = VIEW;
	let tokens = 0;
	let view: PositionView | null = null;
	let mount = 0;
	let relayoutDeferred = false;
	let disposed = false;
	let announced = kept.word;
	let unsaved: SaveSource | null = null;
	let lastSaveAt = Number.NEGATIVE_INFINITY;

	const position = () => browse?.anchor.word ?? kept.word;
	const at = (word: number): KeptWord => ({ word: clampWord(word, wordCount), offsetPx: 0 });

	/** Saves the position if it moved; `onCadence` defers a save inside `OWNER_SAVE_MS` of the last. */
	const commit = (source: SaveSource, onCadence = false) => {
		if (disposed) return;
		const word = position();
		if (word !== announced) {
			announced = word;
			unsaved = source;
			for (const listener of listeners) listener(word, source);
		}
		if (unsaved === null || (onCadence && now() - lastSaveAt < OWNER_SAVE_MS)) return;
		writer.save(word, unsaved);
		unsaved = null;
		lastSaveAt = now();
	};

	const saveDue = (source?: SaveSource) => {
		if (unsaved === null) return;
		if (source) unsaved = source;
		commit(unsaved);
	};

	/** `keepInput` for the reader's own re-show, so wheel or key input on its way stays the user's. */
	const seek = (keepInput = false) => {
		if (!view) return;
		const target = view.seek(kept);
		if (target === null) return;
		if (keepInput) intent.reaim(target);
		else intent.aim(target);
	};

	const reaim = () => {
		relayoutDeferred = false;
		if (!view) return;
		const offset = view.offsetOf(kept.word);
		if (offset === null || Math.abs(offset - kept.offsetPx) > SHIFT_TOLERANCE_PX) seek(true);
	};

	const emitBrowse = (event: BrowseEvent) => {
		for (const listener of browseListeners) listener(event);
	};

	const startBrowse = (anchor: KeptWord, byVoice = false) => {
		detectors.reset();
		browse = { anchor, byVoice };
		emitBrowse({ kind: "enter", anchor: anchor.word });
	};

	const endBrowse = (
		how: "back" | "read" | "resumed" | "navigate",
		streak = null as ReadingStreak | null,
	) => {
		const left = browse;
		browse = null;
		detectors.reset();
		if (left) emitBrowse({ kind: "leave", anchor: left.anchor.word, word: kept.word, how, streak });
	};

	const viewSettled = (to: KeptWord) => {
		const from = kept.word;
		if (owner.kind === "voice") {
			if (owner.playing && !owner.detached) {
				owner.detached = true;
				startBrowse(kept, true);
			}
			kept = to;
			if (!owner.detached) commit("settle");
			else if (!owner.playing) resumeIfReading(from, to.word);
			return;
		}
		kept = to;
		if (browse) {
			resumeIfReading(from, to.word);
			return;
		}
		const anchor = detectors.skimAnchor(from, to.word);
		if (anchor === null) return commit("settle");
		startBrowse(at(anchor));
		commit("browse");
		// Today's browse mode counts the skim's own settle towards resuming.
		resumeIfReading(from, to.word);
	};

	const settle = (verdict: ScrollVerdict) => {
		if (verdict === "user") {
			relayoutDeferred = false;
			const sample = view?.sample();
			if (sample && owner.kind !== "rsvp")
				viewSettled({ word: clampWord(sample.word, wordCount), offsetPx: sample.offsetPx });
		} else if (relayoutDeferred && !intent.inGesture()) {
			reaim();
		}
	};

	// A leave, a flush or a view swap mid-scroll: the scroll so far is the user's (part 2 §12.2). A resting finger moved nothing.
	const settleOpenScroll = () => {
		if (intent.takeOpenScroll()) settle("user");
	};
	const letGoOfView = () => {
		settleOpenScroll();
		view = null;
	};

	/** The voice goes to `word`, following again. */
	const moveVoiceTo = (word: number) => {
		if (owner.kind !== "voice") return;
		if (owner.playing) owner.moveVoice(word);
		owner.detached = false;
	};

	function navigate(word: number, source: SaveSource) {
		if (owner.kind === "rsvp") return;
		relayoutDeferred = false;
		kept = at(word);
		moveVoiceTo(kept.word);
		endBrowse("navigate");
		commit(source);
		seek();
	}

	function readFromHere(streak: ReadingStreak | null = null) {
		if (!browse) return;
		if (owner.kind === "voice" && browse.byVoice) moveVoiceTo(kept.word);
		endBrowse(streak ? "resumed" : "read", streak);
		commit("browse");
	}

	function resumeIfReading(from: number, to: number) {
		const streak = detectors.readingResumed(from, to);
		if (streak) readFromHere(streak);
	}

	const isOwner = (kind: "rsvp" | "voice", token: number) =>
		!disposed && owner.kind === kind && owner.token === token;

	// A word RSVP or the voice holds back for its cadence is not in the writer yet.
	const flushAll = () => {
		settleOpenScroll();
		saveDue();
		return writer.flush();
	};
	const unregisterFlush = registerPositionFlush(flushAll);

	return {
		word: position,
		kept: () => kept,
		browseAnchor: () => browse?.anchor ?? null,
		attach(next) {
			const token = ++mount;
			view = next;
			relayoutDeferred = false;
			seek();
			return () => {
				if (token === mount) letGoOfView();
			};
		},
		press: () => intent.press(),
		release: () => settle(intent.release()),
		wheel: () => intent.wheel(),
		key: () => intent.key(),
		scroll: () => intent.scroll(),
		scrollEnd: (top) => settle(intent.scrollEnd(top)),
		turn: () => settle("user"),
		navigate,
		adopt(word) {
			if (!browse) return navigate(word, "adopted");
			browse.anchor = at(word);
			commit("adopted");
		},
		jump(word) {
			if (owner.kind === "rsvp") return;
			const target = at(word);
			// Playing, the voice goes there; paused, the jump is the reader's spot (the legacy reader's rule).
			if (owner.kind === "voice") return navigate(target.word, "jump");
			relayoutDeferred = false;
			if (!browse && target.word !== kept.word) startBrowse(kept);
			kept = target;
			seek();
		},
		back() {
			if (!browse || owner.kind === "rsvp") return;
			kept = browse.anchor;
			if (owner.kind === "voice") owner.detached = false;
			endBrowse("back");
			seek();
		},
		readFromHere: () => {
			if (owner.kind !== "rsvp") readFromHere();
		},
		rsvp() {
			saveDue();
			// RSVP never browses: it reads from the browsed spot.
			if (browse) readFromHere();
			const token = ++tokens;
			owner = { kind: "rsvp", token };
			const show = (word: number, onCadence: boolean) => {
				if (!isOwner("rsvp", token)) return;
				kept = at(word);
				commit("rsvp", onCadence);
			};
			return {
				word: (word) => show(word, true),
				jump: (word) => show(word, false),
				pause: () => {
					if (isOwner("rsvp", token)) saveDue();
				},
				exit: () => {
					if (!isOwner("rsvp", token)) return;
					saveDue("rsvp-exit");
					owner = VIEW;
					seek();
				},
			};
		},
		voice(moveVoice) {
			saveDue();
			if (browse) readFromHere();
			const token = ++tokens;
			const voice = { kind: "voice" as const, token, playing: true, detached: false, moveVoice };
			owner = voice;
			return {
				spoken(word) {
					if (!isOwner("voice", token) || !voice.playing) return;
					const spoken = at(word);
					if (voice.detached && browse) {
						browse.anchor = spoken;
					} else {
						kept = spoken;
						if (!intent.inGesture()) seek(true);
					}
					commit("read-aloud", true);
				},
				pause() {
					if (!isOwner("voice", token)) return;
					voice.playing = false;
					saveDue();
				},
				resume() {
					if (!isOwner("voice", token)) return position();
					voice.playing = true;
					return position();
				},
				stop() {
					if (!isOwner("voice", token)) return;
					saveDue();
					owner = VIEW;
					// Stopped while detached: browse anchored at the spoken word (design Q2).
					if (browse) browse.byVoice = false;
				},
			};
		},
		playback: () =>
			owner.kind === "rsvp" ? "rsvp" : owner.kind === "voice" && owner.playing ? "voice" : null,
		relayout() {
			if (intent.inGesture()) {
				relayoutDeferred = true;
				return;
			}
			reaim();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		onBrowse(listener) {
			browseListeners.add(listener);
			return () => browseListeners.delete(listener);
		},
		flush: flushAll,
		async dispose() {
			letGoOfView();
			saveDue();
			unregisterFlush();
			disposed = true;
			mount++;
			listeners.clear();
			browseListeners.clear();
			await writer.dispose();
		},
	};
}
