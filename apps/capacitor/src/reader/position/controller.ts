import { clampWord } from "../../pages/reader/external-position";
import { registerPositionFlush } from "../../services/position-flush";
import { countPosition, reportForeignScroll } from "../../services/telemetry/reader-events";
import type { SaveSource } from "../../test-hooks/reader";
import { ownerHandle } from "./auto-scroll";
import { createChannel } from "./channel";
import { isUnmoved, sampledWord } from "./content-check";
import { followShown, foreignDriftPx, seekAndNote } from "./foreign-move";
import { createGestureTail } from "./gesture-tail";
import { afterThreeFrames } from "./input-frames";
import { createIntent } from "./intent";
import { withJumpHistory } from "./jump-history";
import { createBrowseDetectors, type Owner, playbackOf, type ReadingStreak } from "./owners";
import type { SaveWriter, Schedule } from "./save-writer";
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

type Browse = {
	anchor: KeptWord;
	byVoice: boolean;
	viewAt?: KeptWord;
	voiceStoppedAt?: KeptWord;
};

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
	detectSkims?: boolean;
	/** Defers a user scroll's settle by its tail; without it an end settles at once. */
	schedule?: Schedule;
}): PositionController {
	const { wordCount, writer, now = Date.now } = options;
	const intent = createIntent(now, options.afterInputFrames ?? afterThreeFrames);
	const detectors = createBrowseDetectors(now, options.detectSkims, () => view?.browsePace);
	const moves = createChannel<Parameters<PositionListener>>();
	const browses = createChannel<[BrowseEvent]>();
	const gestureEnds = createChannel<[flushed: boolean]>();
	const playbackEnds = createChannel<[]>();
	let kept: KeptWord = { word: clampWord(options.word, wordCount), offsetPx: 0 };
	let browse: Browse | null = null;
	let owner: Owner = VIEW;
	let tokens = 0;
	let view: PositionView | null = null;
	let mount = 0;
	let relayoutDeferred = false;
	let relayoutAt = Number.NEGATIVE_INFINITY;
	let laidOutHeight: number | null = null; // the last relayout's: a scroll at another height is a resize on its way
	let disposed = false;
	let announced = kept.word;
	let shown: KeptWord | null = null; // where the view shows text off the kept word, unsaved (E1)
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
			moves.emit(word, source);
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
		const target = seekAndNote(view, shown ?? kept);
		if (target === null) return;
		(keepInput ? intent.reaim : intent.aim)(target);
	};

	const reaim = () => {
		relayoutDeferred = false;
		if (!view) return;
		const anchor = shown ?? kept;
		const offset = view.offsetOf(anchor.word);
		if (offset === null || Math.abs(offset - anchor.offsetPx) > SHIFT_TOLERANCE_PX) seek(true);
	};

	const startBrowse = (anchor: KeptWord, byVoice = false, viewAt?: KeptWord) => {
		detectors.reset();
		browse = { anchor, byVoice, viewAt };
		if (byVoice && owner.kind === "voice") owner.detached = true;
		browses.emit({ kind: "enter", anchor: anchor.word });
	};

	const endBrowse = (
		how: "back" | "read" | "resumed" | "navigate",
		streak = null as ReadingStreak | null,
	) => {
		const left = browse;
		browse = null;
		detectors.reset();
		if (left)
			browses.emit({ kind: "leave", anchor: left.anchor.word, word: kept.word, how, streak });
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
	const sampled = () => sampledWord(view, wordCount);
	/** Part 2 §7.3: a far one is saved, unless at the end of the book it leaves the kept word in view as §7.1 does; a near one looks like layout drift, so only the view anchor follows it (E1); a voice the view follows owns the position, its next word brings the view back. */
	const foreignSettled = () => {
		const to = sampled();
		if (!view || !to || owner.kind === "rsvp") return;
		if (now() - relayoutAt < AIM_SETTLE_MS) return countPosition("relayout");
		if (view.height() !== laidOutHeight) return countPosition("resize");
		if (owner.kind === "voice" && owner.playing && !owner.detached) return countPosition("voice");
		const moved = Math.abs(foreignDriftPx(view, shown ?? kept));
		if (moved < FOREIGN_MOVE_VH * view.height()) {
			shown = followShown(view, shown ?? kept, to);
			return countPosition("nearForeign");
		}
		if (isUnmoved(view, kept, to)) return;
		reportForeignScroll(moved / view.height());
		if (owner.kind !== "view" || browse) return viewSettled(to);
		keep(to);
		commit("foreign-scroll");
	};

	/** `scrolled` false for a page turn, which moves the page and never a word's offset. */
	const settleView = (verdict: ScrollVerdict, scrolled = true, turnedTo?: KeptWord) => {
		if (verdict === "foreign") {
			foreignSettled();
		} else if (verdict === "user") {
			const to = turnedTo ?? sampled();
			if (to && scrolled && view && isUnmoved(view, shown ?? kept, to)) {
				if (relayoutDeferred && !intent.inGesture()) reaim();
				return;
			}
			relayoutDeferred = false;
			if (to && owner.kind !== "rsvp") viewSettled(to);
		} else if (relayoutDeferred && !intent.inGesture()) {
			reaim();
		}
	};
	const gesture = createGestureTail(intent, options.schedule, settleView, gestureEnds, {
		isViewIgnored: () => owner.kind === "auto",
		beforeInput: endAuto,
	});
	const { tail, settled, inGesture, settle, applyTail, afterTail, dropTail, endDroppedTail } =
		gesture;
	const letGoOfView = () => {
		endAuto();
		gesture.settleOpenScroll(intent.detach());
		view = null;
	};

	const moveVoiceTo = (word: number) => {
		if (owner.kind !== "voice") return;
		if (owner.playing) owner.moveVoice(word);
		owner.detached = false;
	};

	/** `offsetPx`: where the view already shows the word, so nothing scrolls. */
	function show(word: number, offsetPx?: number, opening?: true) {
		dropTail();
		relayoutDeferred = false;
		keep({ word: clampWord(word, wordCount), offsetPx: offsetPx ?? 0, opening });
		if (offsetPx === undefined) seek();
		else intent.aim(null);
	}

	function navigate(word: number, source: SaveSource, offsetPx?: number, opening?: true) {
		endAuto();
		if (owner.kind === "rsvp") return showInRsvp(word, source);
		show(word, offsetPx, opening);
		moveVoiceTo(kept.word);
		endBrowse("navigate");
		commit(source);
		endDroppedTail();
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

	/** RSVP on screen shows a move the reader commits to (Go there, an adopt) as its paused word. */
	function showInRsvp(word: number, source: SaveSource) {
		if (owner.kind !== "rsvp" || !owner.screen) return;
		owner.screen.show(clampWord(word, wordCount));
		keep(at(word));
		commit(source);
	}

	const isOwner = (kind: Exclude<Owner["kind"], "view">, token: number) =>
		!disposed && owner.kind === kind && owner.token === token;

	/** Auto-scroll stops where the view rests, and that word is the reader's (§17 I26). */
	function endAuto() {
		if (owner.kind !== "auto") return;
		keep(sampled() ?? kept);
		owner = VIEW;
		commit("auto-scroll");
		playbackEnds.emit();
	}
	const takeOver = () => {
		endAuto();
		applyTail();
		saveDue();
	};

	// A word RSVP or the voice holds back for its cadence is not in the writer yet.
	const flushAll = () => {
		gesture.settleOpenScroll();
		saveDue();
		return writer.flush();
	};
	const unregisterFlush = registerPositionFlush(flushAll);

	return withJumpHistory({
		word: position,
		kept: () => kept,
		browseAnchor: () => browse?.anchor ?? null,
		listenFrom: () => (voiceReadsOn() ? position() : kept.word),
		attach(next) {
			const token = ++mount;
			// A view mounted over one still attached: the old one's detach is never called.
			if (view) letGoOfView();
			view = next;
			laidOutHeight = next.height();
			relayoutDeferred = false;
			seek();
			return () => {
				if (token === mount) letGoOfView();
			};
		},
		press: afterTail(intent.press),
		release: () => settle(intent.release()),
		wheel: afterTail(intent.wheel),
		key: afterTail(intent.key),
		scroll: gesture.scroll,
		scrollEnd: gesture.scrollEnd,
		turn(slideMs = 0) {
			applyTail(true);
			// A jump while the page slides in (a device's position) replaces the turn; a relayout then keeps the page turned to now.
			if (!tail.start(false, slideMs, sampled())) settled("user", false);
		},
		navigate,
		tapWord(word) {
			const offsetPx = view?.offsetOf(clampWord(word, wordCount)) ?? undefined;
			// Browsing, a tap moves only the browsed spot: Read from here saves it, Back still returns (§17 I5b).
			if (!browse || owner.kind !== "view") return navigate(word, "word-tap", offsetPx);
			show(word, offsetPx);
			endDroppedTail();
		},
		adopt(word) {
			if (!browse) return navigate(word, "adopted");
			const aside = browse.anchor === kept;
			browse.anchor = at(word);
			if (aside) keep(browse.anchor);
			commit("adopted");
		},
		jump(word, offered, offsetPx) {
			if (owner.kind === "rsvp") return;
			endAuto();
			const target = at(word);
			// Playing, the voice goes there; paused, the jump is the reader's spot (the legacy reader's rule),
			// but an offered position is not the reader's move: it browses, and the voice reads on behind it.
			if (owner.kind === "voice" && (owner.playing || !offered))
				return navigate(target.word, "jump", undefined, true);
			if (!browse && target.word !== kept.word) startBrowse(kept, owner.kind === "voice");
			show(target.word, offsetPx, offsetPx === undefined ? true : undefined);
			endDroppedTail();
		},
		jumpAside() {
			endAuto();
			if (owner.kind !== "view") return false;
			dropTail();
			relayoutDeferred = false;
			if (browse) keep(browse.anchor);
			else startBrowse(kept);
			intent.aim(null);
			endDroppedTail();
			return true;
		},
		back() {
			if (!browse || owner.kind === "rsvp") return;
			dropTail();
			keep(browse.anchor);
			if (owner.kind === "voice") owner.detached = false;
			endBrowse("back");
			seek();
			endDroppedTail();
		},
		readFromHere: () => {
			if (owner.kind !== "rsvp") readFromHere();
		},
		leaveBrowse: () => {
			if (owner.kind !== "rsvp") leaveBrowse();
		},
		rsvp(screen) {
			takeOver();
			leaveBrowse();
			const token = ++tokens;
			owner = { kind: "rsvp", token, screen };
			const show = (word: number, onCadence: boolean) => {
				keep(at(word));
				commit("rsvp", onCadence);
			};
			return ownerHandle(() => isOwner("rsvp", token), {
				word: (word: number) => show(word, true),
				jump: (word: number) => show(word, false),
				pause: () => saveDue(),
				exit() {
					saveDue("rsvp-exit");
					owner = VIEW;
					seek();
					playbackEnds.emit();
				},
			});
		},
		voice(moveVoice, follows = () => true) {
			takeOver();
			if (browse && !voiceReadsOn()) readFromHere();
			const token = ++tokens;
			const voice = { kind: "voice" as const, token, playing: true, detached: false, moveVoice };
			owner = voice;
			if (browse) Object.assign(browse, { byVoice: true, voiceStoppedAt: undefined });
			voice.detached = !!browse;
			return {
				spoken(word) {
					if (!isOwner("voice", token) || !voice.playing) return;
					// A page turned while its page slides in is the reader's: it settles before the voice moves on.
					if (tail.isTurning()) applyTail();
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
						if (!inGesture()) seek(true);
					}
					commit("read-aloud", true);
				},
				pause() {
					if (!isOwner("voice", token)) return;
					voice.playing = false;
					saveDue();
					playbackEnds.emit();
				},
				resume() {
					if (isOwner("voice", token)) voice.playing = true;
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
					playbackEnds.emit();
				},
			};
		},
		autoScroll() {
			if (owner.kind !== "view") return null;
			takeOver();
			leaveBrowse();
			const token = ++tokens;
			owner = { kind: "auto", token };
			return ownerHandle(() => isOwner("auto", token), {
				moved() {
					keep(sampled() ?? kept);
					commit("auto-scroll", true);
				},
				stop: endAuto,
			});
		},
		playback: () => playbackOf(owner),
		isPlaying: () =>
			owner.kind === "rsvp"
				? (owner.screen?.isPlaying() ?? true)
				: owner.kind === "voice" && owner.playing,
		relayout() {
			relayoutAt = now();
			laidOutHeight = view?.height() ?? null;
			if (tail.isTurning()) applyTail();
			if (inGesture()) relayoutDeferred = true;
			else reaim();
		},
		rested: () => intent.rested(),
		dropScroll() {
			intent.aim(null);
			shown = sampled() ?? shown;
			reaim();
			gestureEnds.emit(false);
		},
		inGesture,
		isSettling: tail.isPending,
		onGestureEnd: gestureEnds.on,
		onPlaybackEnd: playbackEnds.on,
		subscribe: moves.on,
		onBrowse: browses.on,
		flush: flushAll,
		async dispose() {
			letGoOfView();
			saveDue();
			unregisterFlush();
			disposed = true;
			mount++;
			for (const channel of [moves, browses, gestureEnds, playbackEnds]) channel.clear();
			await writer.dispose();
		},
	});
}
