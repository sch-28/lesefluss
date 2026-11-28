import { clampWord } from "../../pages/reader/external-position";
import { registerPositionFlush } from "../../services/position-flush";
import { reportForeignScroll } from "../../services/telemetry/reader-events";
import { publishSettle, type SaveSource } from "../../test-hooks/reader";
import { afterThreeFrames } from "./input-frames";
import { createIntent } from "./intent";
import { createBrowseDetectors, type Owner, type ReadingStreak } from "./owners";
import type { SaveWriter } from "./save-writer";
import type {
	AfterInputFrames,
	BrowseEvent,
	KeptWord,
	PositionController,
	PositionListener,
	PositionView,
	ScrollVerdict,
} from "./types";

export type {
	BrowseEvent,
	KeptWord,
	PositionController,
	PositionListener,
	PositionView,
} from "./types";

/** RSVP's and the voice's save cadence, the legacy reader's 2 s RSVP throttle. */
export const OWNER_SAVE_MS = 2000;

const SHIFT_TOLERANCE_PX = 1;
/** Part 2 §7.3: a foreign scroll this many screens from the kept word is the reader's new position. */
export const FOREIGN_MOVE_VH = 0.5;
/** A scroll end this soon after a relayout may be the layout settling, never a foreign scroll. */
export const AIM_SETTLE_MS = 300;

type Browse = { anchor: KeptWord; byVoice: boolean; viewAt?: KeptWord; voiceStoppedAt?: KeptWord };

const VIEW: Owner = { kind: "view" };

const listenTo =
	<L>(set: Set<L>) =>
	(listener: L) => {
		set.add(listener);
		return () => set.delete(listener);
	};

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
	detectSkims?: boolean;
}): PositionController {
	const { wordCount, writer } = options;
	const now = options.now ?? Date.now;
	const intent = createIntent(now, options.afterInputFrames ?? afterThreeFrames);
	const detectors = createBrowseDetectors(now, options.detectSkims ?? true);
	const listeners = new Set<PositionListener>();
	const browseListeners = new Set<(event: BrowseEvent) => void>();
	const gestureListeners = new Set<(flushed: boolean) => void>();
	const playbackListeners = new Set<() => void>();
	let kept: KeptWord = { word: clampWord(options.word, wordCount), offsetPx: 0 };
	let browse: Browse | null = null;
	let owner: Owner = VIEW;
	let tokens = 0;
	let view: PositionView | null = null;
	let mount = 0;
	let relayoutDeferred = false;
	let relayoutAt = Number.NEGATIVE_INFINITY;
	let disposed = false;
	let announced = kept.word;
	/** Where the view shows the text when a small foreign scroll moved it off the kept word (E1). */
	let shown: KeptWord | null = null;
	const keep = (to: KeptWord) => {
		kept = to;
		shown = null;
	};
	let unsaved: SaveSource | null = null;
	let lastSaveAt = Number.NEGATIVE_INFINITY;

	const position = () => browse?.anchor.word ?? kept.word;
	const voiceReadsOn = () => browse?.voiceStoppedAt === kept;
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
		const target = view.seek(shown ?? kept);
		if (target === null) return;
		if (keepInput) intent.reaim(target);
		else intent.aim(target);
	};

	const reaim = () => {
		relayoutDeferred = false;
		if (!view) return;
		const anchor = shown ?? kept;
		const offset = view.offsetOf(anchor.word);
		if (offset === null || Math.abs(offset - anchor.offsetPx) > SHIFT_TOLERANCE_PX) seek(true);
	};

	const emitBrowse = (event: BrowseEvent) => {
		for (const listener of browseListeners) listener(event);
	};

	const startBrowse = (anchor: KeptWord, byVoice = false, viewAt?: KeptWord) => {
		detectors.reset();
		browse = { anchor, byVoice, viewAt };
		if (byVoice && owner.kind === "voice") owner.detached = true;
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
			if (owner.playing && !owner.detached) startBrowse(kept, true);
			keep(to);
			if (!owner.detached) commit("settle");
			else if (!owner.playing) resumeIfReading(from, to.word);
			return;
		}
		keep(to);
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

	const gestureEnded = (flushed: boolean) => {
		for (const listener of gestureListeners) listener(flushed);
	};
	const playbackEnded = () => {
		for (const listener of playbackListeners) listener();
	};

	/** Part 2 §7.3: a far one is saved; a near one looks like layout drift, so only the view anchor follows it (E1). */
	const foreignSettled = () => {
		const sample = view?.sample();
		if (!view || !sample || owner.kind === "rsvp" || now() - relayoutAt < AIM_SETTLE_MS) return;
		const offset = view.offsetOf(kept.word);
		const moved = offset === null ? Number.POSITIVE_INFINITY : Math.abs(offset - kept.offsetPx);
		const to = { word: clampWord(sample.word, wordCount), offsetPx: sample.offsetPx };
		if (offset !== null && moved < FOREIGN_MOVE_VH * view.height()) {
			shown = to;
			return;
		}
		reportForeignScroll(moved / view.height());
		if (owner.kind !== "view" || browse) return viewSettled(to);
		keep(to);
		commit("foreign-scroll");
	};

	const settleView = (verdict: ScrollVerdict) => {
		if (verdict === "foreign") {
			foreignSettled();
		} else if (verdict === "user") {
			relayoutDeferred = false;
			const sample = view?.sample();
			if (sample && owner.kind !== "rsvp")
				viewSettled({ word: clampWord(sample.word, wordCount), offsetPx: sample.offsetPx });
		} else if (relayoutDeferred && !intent.inGesture()) {
			reaim();
		}
	};
	const settle = (verdict: ScrollVerdict) => {
		if (import.meta.env.DEV) publishSettle();
		settleView(verdict);
		if (!intent.inGesture()) gestureEnded(false);
	};

	// A leave, a flush or a view swap mid-scroll: the scroll so far is the user's (part 2 §12.2). A resting finger moved nothing.
	const settleOpenScroll = (took = intent.takeOpenScroll()) => {
		if (took) settleView("user");
		gestureEnded(true);
	};
	const letGoOfView = () => {
		settleOpenScroll(intent.detach());
		view = null;
	};

	const moveVoiceTo = (word: number) => {
		if (owner.kind !== "voice") return;
		if (owner.playing) owner.moveVoice(word);
		owner.detached = false;
	};

	/** `offsetPx`: where the view already shows the word, so nothing scrolls. */
	function show(word: number, offsetPx?: number, opening?: true) {
		relayoutDeferred = false;
		keep({ word: clampWord(word, wordCount), offsetPx: offsetPx ?? 0, opening });
		if (offsetPx === undefined) seek();
		else intent.aim(null);
	}

	function navigate(word: number, source: SaveSource, offsetPx?: number, opening?: true) {
		if (owner.kind === "rsvp") return;
		show(word, offsetPx, opening);
		moveVoiceTo(kept.word);
		endBrowse("navigate");
		commit(source);
	}

	function readFromHere(streak: ReadingStreak | null = null) {
		if (!browse) return;
		if (owner.kind === "voice" && browse.byVoice) moveVoiceTo(kept.word);
		endBrowse(streak ? "resumed" : "read", streak);
		commit("browse");
	}

	/** RSVP reads from the browsed spot, or from a stopped Follow-off voice's word while the view has not moved. */
	function leaveBrowse() {
		if (!browse || !voiceReadsOn()) return readFromHere();
		keep(browse.anchor);
		endBrowse("back");
		seek();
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
		listenFrom: () => (voiceReadsOn() ? position() : kept.word),
		attach(next) {
			const token = ++mount;
			// A view mounted over one still attached: the old one's detach is never called.
			if (view) letGoOfView();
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
		tapWord(word) {
			const offsetPx = view?.offsetOf(clampWord(word, wordCount)) ?? undefined;
			// Browsing, a tap moves only the browsed spot: Read from here saves it, Back still returns (§17 I5b).
			if (browse && owner.kind === "view") show(word, offsetPx);
			else navigate(word, "word-tap", offsetPx);
		},
		adopt(word) {
			if (!browse) return navigate(word, "adopted");
			browse.anchor = at(word);
			commit("adopted");
		},
		jump(word) {
			if (owner.kind === "rsvp") return;
			const target = at(word);
			// Playing, the voice goes there; paused, the jump is the reader's spot (the legacy reader's rule).
			if (owner.kind === "voice") return navigate(target.word, "jump", undefined, true);
			if (!browse && target.word !== kept.word) startBrowse(kept);
			show(target.word, undefined, true);
		},
		back() {
			if (!browse || owner.kind === "rsvp") return;
			keep(browse.anchor);
			if (owner.kind === "voice") owner.detached = false;
			endBrowse("back");
			seek();
		},
		readFromHere: () => {
			if (owner.kind !== "rsvp") readFromHere();
		},
		leaveBrowse: () => {
			if (owner.kind !== "rsvp") leaveBrowse();
		},
		rsvp() {
			saveDue();
			leaveBrowse();
			const token = ++tokens;
			owner = { kind: "rsvp", token };
			const show = (word: number, onCadence: boolean) => {
				if (!isOwner("rsvp", token)) return;
				keep(at(word));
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
					playbackEnded();
				},
				isCurrent: () => isOwner("rsvp", token),
			};
		},
		voice(moveVoice, follows = () => true) {
			saveDue();
			if (browse && !voiceReadsOn()) readFromHere();
			const token = ++tokens;
			const voice = { kind: "voice" as const, token, playing: true, detached: false, moveVoice };
			owner = voice;
			if (browse) Object.assign(browse, { byVoice: true, voiceStoppedAt: undefined });
			voice.detached = !!browse;
			return {
				spoken(word) {
					if (!isOwner("voice", token) || !voice.playing) return;
					if (!voice.detached && !follows()) startBrowse(kept, true, kept);
					// Left behind only by Follow off, the view follows again once it is back on.
					else if (voice.detached && follows() && browse?.viewAt === kept) {
						voice.detached = false;
						endBrowse("back");
					}
					const spoken = at(word);
					if (voice.detached && browse) {
						browse.anchor = spoken;
					} else {
						keep(spoken);
						if (!intent.inGesture()) seek(true);
					}
					commit("read-aloud", true);
				},
				pause() {
					if (!isOwner("voice", token)) return;
					voice.playing = false;
					saveDue();
					playbackEnded();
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
					// Stopped while detached: browse anchored at the spoken word (design Q2), read on from with Follow off and the view untouched.
					if (browse) {
						const untouched = browse.viewAt === kept;
						Object.assign(browse, { byVoice: false, voiceStoppedAt: untouched ? kept : undefined });
					}
					playbackEnded();
				},
			};
		},
		playback: () =>
			owner.kind === "rsvp" ? "rsvp" : owner.kind === "voice" && owner.playing ? "voice" : null,
		relayout() {
			relayoutAt = now();
			if (intent.inGesture()) {
				relayoutDeferred = true;
				return;
			}
			reaim();
		},
		rested: () => intent.rested(),
		inGesture: () => intent.inGesture(),
		onGestureEnd: listenTo(gestureListeners),
		onPlaybackEnd: listenTo(playbackListeners),
		subscribe: listenTo(listeners),
		onBrowse: listenTo(browseListeners),
		flush: flushAll,
		async dispose() {
			letGoOfView();
			saveDue();
			unregisterFlush();
			disposed = true;
			mount++;
			listeners.clear();
			browseListeners.clear();
			gestureListeners.clear();
			playbackListeners.clear();
			await writer.dispose();
		},
	};
}
