import { decideExternalPosition } from "../../../../pages/reader/external-position";
import type { SaveSource } from "../../../../test-hooks/reader";
import { createBrowseDetectors } from "../../owners";

/**
 * What the reader last chose, by the rules of part 2 (§7 input and settles, §10 owners,
 * §11.2 positions from elsewhere), written apart from the controller. It reads the world's
 * geometry (what the screen shows) and nothing of the controller's state. Two pure rule
 * functions are shared on purpose: the external-position decision and the reading-resume
 * detector, both tested on their own.
 */

export const RULES = {
	tailMs: 150,
	armedQuietMs: 1000,
	inputFramesMs: 48,
	maxIdleLiveMs: 3000,
	ownerSaveMs: 2000,
	foreignMoveVh: 0.5,
	aimSettleMs: 300,
	movePx: 4,
	aimTolerancePx: 1,
	shiftTolerancePx: 1,
	toastMs: 10_000,
};

export type Kept = { word: number; offsetPx: number };
export type Move = { word: number; source: SaveSource };
/** A row from sync; `isInDb` false when the pull skipped it for the newer row in the DB. */
export type Row = { word: number; rev: number; isInDb: boolean };
export type Toast = { label: "Undo" | "Go there"; word: number; asJump: boolean; until: number };

/** The world as the screen shows it, never the controller. */
export type Ground = {
	now(): number;
	wordCount: number;
	sample(): Kept | null;
	offsetOf(word: number): number | null;
	height(): number;
	atEnd(): boolean;
	isAttached(): boolean;
	isShown(): boolean;
	rsvpPlaying(): boolean;
	moveVoice(word: number): void;
	schedule(run: () => void, ms: number): () => void;
};

type Verdict = "user" | "aimed" | "none" | "foreign";

/** §7.1 input windows: what closed a scroll, by the input around it. */
class Windows {
	presses = 0;
	open = false;
	moved = false;
	endWhilePressed = false;
	aim: number | null = null;
	inputAt = Number.NEGATIVE_INFINITY;
	landedAt = Number.NEGATIVE_INFINITY;
	heldSince = Number.NEGATIVE_INFINITY;
	constructor(private now: () => number) {}

	private openWindow() {
		this.aim = null;
		if (!this.open) {
			this.open = true;
			this.moved = false;
		}
	}
	private expire() {
		const quiet = this.now() - this.inputAt > RULES.armedQuietMs;
		if (this.open && this.presses === 0 && !this.moved && this.now() >= this.landedAt && quiet)
			this.close();
	}
	private close(ended = false): Verdict {
		const verdict = this.moved || ended ? "user" : "none";
		this.open = false;
		this.moved = false;
		this.endWhilePressed = false;
		return verdict;
	}
	press() {
		if (this.presses === 0) this.heldSince = this.now();
		this.presses++;
		this.openWindow();
	}
	release(): Verdict {
		if (this.presses === 0) return "none";
		this.presses--;
		if (this.presses > 0 || !this.open) return "none";
		if (this.endWhilePressed || !this.moved) return this.close();
		return "none";
	}
	arm() {
		this.openWindow();
		this.inputAt = this.now();
		this.landedAt = this.now() + RULES.inputFramesMs;
	}
	scroll() {
		this.expire();
		if (!this.open) {
			if (this.presses === 0) return;
			const aim = this.aim;
			this.openWindow();
			this.aim = aim;
		}
		this.moved = true;
		this.endWhilePressed = false;
	}
	resume() {
		this.openWindow();
		this.moved = true;
	}
	scrollEnd(top: number): Verdict {
		this.expire();
		const atAim = this.aim !== null && Math.abs(top - this.aim) <= RULES.aimTolerancePx;
		if (this.open) {
			if (this.presses > 0) {
				if (atAim) {
					this.aim = null;
					this.moved = false;
					this.endWhilePressed = false;
					return "aimed";
				}
				if (this.moved && this.now() - this.heldSince >= RULES.maxIdleLiveMs) {
					this.moved = false;
					this.endWhilePressed = false;
					return "user";
				}
				this.endWhilePressed = this.moved;
				return "none";
			}
			if (!atAim) return this.close(true);
			this.aim = null;
			this.moved = false;
			return "aimed";
		}
		if (!atAim) return this.aim === null ? "foreign" : "none";
		this.aim = null;
		return "aimed";
	}
	aimAt(top: number | null) {
		if (this.open) this.close();
		this.aim = top;
	}
	reaimAt(top: number) {
		this.aim = top;
	}
	rested() {
		this.aim = null;
	}
	inGesture() {
		this.expire();
		return this.presses > 0 || (this.open && this.moved);
	}
	takeOpen() {
		return this.open && this.moved && this.close() === "user";
	}
	detach() {
		const took = this.open && this.moved;
		this.close();
		this.presses = 0;
		return took;
	}
}

type Browse = { anchor: Kept; byVoice: boolean };
type Owner = { kind: "view" } | { kind: "rsvp" } | { kind: "voice"; playing: boolean };
type Pending = { scrolled: boolean; to?: Kept; cancel: () => void };

export class PositionModel {
	kept: Kept;
	shown: Kept | null = null;
	landedPx: number | null = null;
	shownLandedPx: number | null = null;
	/** The shown spot's signed foreign drift so far, carried across a rewrap of the kept word. */
	shownCarriedPx = 0;
	browse: Browse | null = null;
	owner: Owner = { kind: "view" };
	win: Windows;
	pending: Pending | null = null;
	tailDropped = false;
	relayoutAt = Number.NEGATIVE_INFINITY;
	laidOutHeight: number | null = null;
	moves: Move[] = [];
	announced: number;
	/** Follow (§11.2) state. */
	seenRev: number;
	durable: number;
	undo: { word: number; until: number } | null = null;
	pull: Row | null = null;
	/** The newest landed save was RSVP's or the voice's, and the reader has not followed a position since. */
	isPlaybackSaveNewest = false;
	device: { word: number; rev: number; byPlayback: boolean } | null = null;
	toast: Toast | null = null;
	/** What the DB should end up holding once every write landed. */
	expectedDb: number;
	/** A device ahead not yet followed stays in the DB only until the reader's own next save. */
	orOwnPosition = false;
	private resume = createBrowseDetectors(() => this.g.now(), false);

	constructor(
		private g: Ground,
		word: number,
		baseRev: number,
	) {
		this.kept = { word: this.clamp(word), offsetPx: 0 };
		this.announced = this.kept.word;
		this.seenRev = baseRev;
		this.durable = this.kept.word;
		this.expectedDb = this.kept.word;
		this.win = new Windows(g.now);
	}

	clamp = (word: number) => Math.min(Math.max(word, 0), Math.max(this.g.wordCount - 1, 0));
	pos = () => this.browse?.anchor.word ?? this.kept.word;
	private at = (word: number): Kept => ({ word: this.clamp(word), offsetPx: 0 });
	private keep(to: Kept) {
		this.kept = to;
		this.shown = null;
		this.landedPx = null;
		this.shownLandedPx = null;
	}
	/** The reader's own seek placed the view; a view too short for the kept offset put the word elsewhere. */
	sought() {
		if (this.shown) this.shownLandedPx = this.g.offsetOf(this.shown.word);
		else this.landedPx = this.g.offsetOf(this.kept.word);
	}
	/** §7.1's content baseline: where the last aim put the word, else its kept offset. */
	private baseline(anchor: Kept) {
		const landed = anchor === this.shown ? this.shownLandedPx : this.landedPx;
		return landed ?? anchor.offsetPx;
	}
	private isAside = () => this.browse !== null && this.browse.anchor === this.kept;

	commit(source: SaveSource) {
		const word = this.pos();
		if (word === this.announced) return;
		this.announced = word;
		this.moves.push({ word, source });
		this.expectedDb = word;
		this.orOwnPosition = false;
		if (this.undo && source !== "adopted" && source !== "foreign-scroll") {
			const shown = this.undo.until > this.g.now();
			this.undo = null;
			if (shown) this.toast = null;
		}
	}

	inGesture = () => this.win.inGesture() || this.pending?.scrolled === true;
	isSettling = () => this.pending !== null;
	playback = () =>
		this.owner.kind === "rsvp"
			? "rsvp"
			: this.owner.kind === "voice" && this.owner.playing
				? "voice"
				: null;

	private startBrowse(anchor: Kept, byVoice = false) {
		this.resume.reset();
		this.browse = { anchor, byVoice };
	}
	private endBrowse() {
		this.browse = null;
		this.resume.reset();
	}
	private resumeIfReading(from: number, to: number) {
		if (this.resume.readingResumed(from, to)) this.readHere();
	}
	private readHere() {
		if (!this.browse) return;
		if (this.owner.kind === "voice" && this.browse.byVoice) this.moveVoice(this.kept.word);
		this.endBrowse();
		this.commit("browse");
	}
	private moveVoice(word: number) {
		if (this.owner.kind === "voice" && this.owner.playing) this.g.moveVoice(word);
	}
	private detachedVoice = () => this.owner.kind === "voice" && this.browse !== null;

	private unmoved(anchor: Kept, to: Kept) {
		const offset = this.g.offsetOf(anchor.word);
		if (offset === null) return false;
		if (Math.abs(offset - this.baseline(anchor)) < RULES.movePx) return true;
		return to.word < anchor.word && offset < this.g.height() && this.g.atEnd();
	}

	private viewSettled(to: Kept) {
		const from = this.kept.word;
		if (this.owner.kind === "voice") {
			const detached = this.detachedVoice();
			if (this.owner.playing && !detached) this.startBrowse(this.kept, true);
			this.keep(to);
			if (!this.detachedVoice()) this.commit("settle");
			else if (!this.owner.playing) this.resumeIfReading(from, to.word);
			return;
		}
		this.keep(to);
		if (this.browse) return this.resumeIfReading(from, to.word);
		this.commit("settle");
	}

	private foreignSettled() {
		const to = this.g.sample();
		if (!this.g.isAttached() || !to || this.owner.kind === "rsvp") return;
		if (this.g.now() - this.relayoutAt < RULES.aimSettleMs) return;
		if (this.g.height() !== this.laidOutHeight) return;
		if (this.owner.kind === "voice" && this.owner.playing && !this.detachedVoice()) return;
		const anchor = this.shown ?? this.kept;
		const offset = this.g.offsetOf(anchor.word);
		const drift =
			offset === null
				? Number.POSITIVE_INFINITY
				: offset - this.baseline(anchor) + (this.shown ? this.shownCarriedPx : 0);
		if (Math.abs(drift) < RULES.foreignMoveVh * this.g.height()) {
			this.shown = to;
			this.shownLandedPx = null;
			this.shownCarriedPx = drift;
			return;
		}
		if (this.unmoved(this.kept, to)) return;
		if (this.owner.kind !== "view" || this.browse) return this.viewSettled(to);
		this.keep(to);
		this.commit("foreign-scroll");
	}

	private settleView(verdict: Verdict, scrolled = true, turnedTo?: Kept) {
		if (verdict === "foreign") return this.foreignSettled();
		if (verdict !== "user") return;
		const to = turnedTo ?? (this.g.isAttached() ? (this.g.sample() ?? undefined) : undefined);
		if (to && scrolled && this.g.isAttached() && this.unmoved(this.shown ?? this.kept, to)) return;
		if (to && this.owner.kind !== "rsvp") this.viewSettled(to);
	}

	private settled(verdict: Verdict, scrolled = true, to?: Kept) {
		this.settleView(verdict, scrolled, to);
		if (!this.inGesture()) this.gestureEnd(false);
	}

	private startPending(scrolled: boolean, ms: number, to?: Kept) {
		if (ms <= 0) return false;
		this.takePending();
		const cancel = this.g.schedule(() => {
			this.pending = null;
			this.settled("user", scrolled, to);
		}, ms);
		this.pending = { cancel, scrolled, to };
		return true;
	}
	private takePending() {
		const was = this.pending;
		was?.cancel();
		this.pending = null;
		return was;
	}
	applyPending() {
		const was = this.takePending();
		if (was) this.settled("user", was.scrolled, was.to);
	}
	private dropPending() {
		this.tailDropped = this.takePending() !== null || this.tailDropped;
	}
	private endDropped() {
		const ends = this.tailDropped && !this.inGesture();
		this.tailDropped = false;
		if (ends) this.gestureEnd(false);
	}
	private settle(verdict: Verdict) {
		if (verdict === "user" && !this.win.inGesture() && this.startPending(true, RULES.tailMs))
			return;
		this.settled(verdict);
	}
	private settleOpen(took: boolean) {
		const was = this.takePending();
		if (was || took) this.settleView("user", was?.scrolled ?? true, was?.to);
		this.gestureEnd(true);
	}

	press() {
		this.applyPending();
		this.win.press();
	}
	release() {
		this.settle(this.win.release());
	}
	arm() {
		this.applyPending();
		this.win.arm();
	}
	scroll() {
		if (this.takePending()) this.win.resume();
		else this.win.scroll();
	}
	scrollEnd(top: number) {
		this.settle(this.win.scrollEnd(top));
	}
	turn(slideMs: number, to: Kept | undefined) {
		const was = this.takePending();
		if (was) this.settleView("user", was.scrolled, was.to);
		if (!this.startPending(false, slideMs, to)) this.settled("user", false);
	}
	aimed(top: number | null) {
		this.win.aimAt(top);
	}
	reaimed(top: number) {
		this.win.reaimAt(top);
	}
	rested() {
		this.win.rested();
	}

	private show(word: number, offsetPx?: number) {
		this.dropPending();
		this.keep({ word: this.clamp(word), offsetPx: offsetPx ?? 0 });
		if (offsetPx !== undefined) this.win.aimAt(null);
	}
	navigate(word: number, source: SaveSource, offsetPx?: number) {
		if (this.owner.kind === "rsvp") {
			this.keep(this.at(word));
			return this.commit(source);
		}
		this.show(word, offsetPx);
		if (this.owner.kind === "voice") this.moveVoice(this.kept.word);
		this.endBrowse();
		this.commit(source);
		this.endDropped();
	}
	tap(word: number) {
		const target = this.clamp(word);
		const offsetPx = this.g.offsetOf(target) ?? undefined;
		if (!this.browse || this.owner.kind !== "view")
			return this.navigate(word, "word-tap", offsetPx);
		this.show(word, offsetPx);
		this.endDropped();
	}
	adopt(word: number) {
		if (!this.browse) return this.navigate(word, "adopted");
		const aside = this.isAside();
		this.browse.anchor = this.at(word);
		if (aside) this.keep(this.browse.anchor);
		this.commit("adopted");
	}
	jump(word: number, offered = false) {
		if (this.owner.kind === "rsvp") return;
		const target = this.at(word);
		if (this.owner.kind === "voice" && (this.owner.playing || !offered))
			return this.navigate(target.word, "jump");
		if (!this.browse && target.word !== this.kept.word)
			this.startBrowse(this.kept, this.owner.kind === "voice");
		this.show(target.word);
		this.endDropped();
	}
	jumpAside(): boolean {
		if (this.owner.kind !== "view") return false;
		this.dropPending();
		if (this.browse) this.keep(this.browse.anchor);
		else this.startBrowse(this.kept);
		this.win.aimAt(null);
		this.endDropped();
		return true;
	}
	back() {
		if (!this.browse || this.owner.kind === "rsvp") return;
		this.dropPending();
		this.keep(this.browse.anchor);
		this.endBrowse();
		this.endDropped();
	}
	readFromHere() {
		if (this.owner.kind !== "rsvp") this.readHere();
	}
	relayout() {
		this.relayoutAt = this.g.now();
		this.laidOutHeight = this.g.isAttached() ? this.g.height() : null;
		if (this.pending?.scrolled === false) this.applyPending();
	}
	attach() {
		if (this.g.isAttached()) this.letGo();
		this.laidOutHeight = this.g.height();
	}
	letGo() {
		this.settleOpen(this.win.detach());
	}
	flush() {
		this.settleOpen(this.win.takeOpen());
	}

	rsvpEnter() {
		this.applyPending();
		this.readHere();
		this.owner = { kind: "rsvp" };
	}
	rsvpReport(word: number) {
		if (this.owner.kind !== "rsvp") return;
		this.keep(this.at(word));
		this.commit("rsvp");
	}
	rsvpExit() {
		if (this.owner.kind !== "rsvp") return;
		this.owner = { kind: "view" };
		this.playbackEnd();
	}
	voiceStart() {
		this.applyPending();
		this.readHere();
		this.owner = { kind: "voice", playing: true };
	}
	spoken(word: number) {
		if (this.owner.kind !== "voice" || !this.owner.playing) return;
		if (this.pending?.scrolled === false) this.applyPending();
		const spoken = this.at(word);
		if (this.browse) this.browse.anchor = spoken;
		else this.keep(spoken);
		this.commit("read-aloud");
	}
	voicePause() {
		if (this.owner.kind !== "voice") return;
		this.owner.playing = false;
		this.playbackEnd();
	}
	voiceResume(): number {
		if (this.owner.kind === "voice") this.owner.playing = true;
		return this.pos();
	}
	voiceStop() {
		if (this.owner.kind !== "voice") return;
		this.owner = { kind: "view" };
		if (this.browse) this.browse.byVoice = false;
		this.playbackEnd();
	}

	private gestureEnd(flushed: boolean) {
		const pull = this.pull;
		this.pull = null;
		if (pull) this.decide(pull, !flushed);
		this.decideDevice();
	}
	private playbackEnd() {
		this.decideDevice();
	}
	private offer(label: Toast["label"], word: number, asJump = false) {
		this.toast = { label, word, asJump, until: this.g.now() + RULES.toastMs };
	}
	/** The DB now holds the reader's word, written over the row at `over`: a row waiting at or below it is gone. */
	written(word: number, over: number, source: SaveSource) {
		this.durable = word;
		this.isPlaybackSaveNewest = source === "rsvp" || source === "read-aloud";
		if (this.pull && this.pull.rev <= over) {
			this.pull = null;
			this.expectedDb = this.announced;
		}
	}
	consider(row: Row) {
		if (this.device && row.rev > this.device.rev) this.device = null;
		if (!this.inGesture() && !this.isSettling()) return this.decide(row, true);
		if (!this.pull || row.rev >= this.pull.rev) this.pull = row;
	}
	private decide(row: Row, canOffer: boolean) {
		const theirs = this.clamp(row.word);
		const ours = this.pos();
		const decision = decideExternalPosition(
			{ wordPosition: theirs, updatedAt: row.rev },
			{
				seenRev: this.seenRev,
				isOwnRevision: () => false,
				ourWord: ours,
				hasLocalMove: ours !== this.durable,
				isRsvpPlaying: this.owner.kind === "rsvp" && this.g.rsvpPlaying(),
				isReadAloudPlaying: this.playback() === "voice",
				isSkippedForPlaybackSave: !row.isInDb && this.isPlaybackSaveNewest,
			},
		);
		if (decision === "ignore") return;
		this.seenRev = Math.max(this.seenRev, row.rev);
		// A skipped row leaves the DB as it is: what it holds stays what the reader last saved.
		if (decision === "advance") {
			if (row.isInDb) this.orOwnPosition = false;
			if (row.isInDb && theirs === ours) this.durable = theirs;
			return;
		}
		this.orOwnPosition = false;
		if (row.isInDb) this.durable = theirs;
		if (decision === "keep") {
			this.undo = null;
			this.expectedDb = ours;
			if (canOffer) this.offer("Go there", theirs);
			return;
		}
		const back = this.undo && this.undo.until > this.g.now() ? this.undo.word : ours;
		this.undo = { word: back, until: this.g.now() + RULES.toastMs };
		this.isPlaybackSaveNewest = false;
		this.adopt(theirs);
		this.expectedDb = theirs;
		if (!canOffer || !this.g.isShown() || this.browse !== null) return;
		this.offer("Undo", back);
	}
	deviceSeen(word: number, rev: number) {
		if (word < 0 || word >= this.g.wordCount || rev <= this.seenRev) return;
		this.seenRev = rev;
		const ours = this.pos();
		this.durable = word;
		this.expectedDb = word;
		this.orOwnPosition = false;
		if (word >= ours) {
			this.device = { word, rev, byPlayback: this.playback() !== null };
			this.orOwnPosition = true;
		} else {
			this.device = null;
			this.expectedDb = ours;
		}
		this.decideDevice();
	}
	private decideDevice() {
		if (!this.device || this.inGesture() || this.playback()) return;
		const { word, byPlayback } = this.device;
		this.device = null;
		if (byPlayback) {
			if (word > this.pos() && this.g.isShown()) this.offer("Go there", word, true);
		} else if (word >= this.pos()) {
			this.isPlaybackSaveNewest = false;
			this.adopt(word);
		}
	}
	toastClick() {
		const toast = this.liveToast();
		this.toast = null;
		if (!toast) return;
		if (toast.asJump) this.jump(toast.word, true);
		else this.navigate(toast.word, "jump");
	}
	liveToast() {
		return this.toast && this.toast.until > this.g.now() ? this.toast : null;
	}
}
