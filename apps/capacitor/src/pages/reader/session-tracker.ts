/**
 * SessionTracker: pure (no React, no DB) state machine for one reading
 * sitting. The hook in `use-reading-session.ts` subscribes lifecycle
 * signals (visibility, App state, isReading, RSVP isPlaying) and
 * persistence into this class.
 *
 * Positions are word indices.
 *
 * State machine:
 *   - no-session: idle, nothing accruing
 *   - active:     time accruing into accumulatedActiveMs
 *   - soft-paused: session alive, time frozen (activeSinceMs=null), resumes
 *                  on next activity signal or position progress
 *
 * Transitions:
 *   - shouldBeActive (reading && foreground) drives session open/resume
 *   - 3 min without activity while active → soft pause (keep session)
 *   - 10 min without activity → hard end (finalize row, clear session)
 *   - background returns after >10 min → finalize old, open new
 *   - background returns within 10 min → resume same session
 *   - poll gap > POLL_THROTTLE_GUARD_MS → assume timer was suspended;
 *     don't count gap as idle (resets activity clock to now)
 *
 * Words read is the merged length of the ranges travelled forward at reading
 * pace (see "read span" in CONTEXT.md), not the distance between the first and
 * last position.
 */

import {
	CREDIT_BURST_WORDS,
	creditCeilingWpm,
	type MeasuredReadingMode,
	refillCredit,
	SANE_WPM_CEILING,
	spendCredit,
	wordPos,
} from "@lesefluss/core";
import type { CarryStore, SittingCarry } from "../../services/reading-sessions/carry";
import {
	HARD_END_MS,
	MIN_DURATION_MS,
	MIN_WORDS,
	type PersistKind,
	SEGMENT_MS,
	type SessionRow,
} from "../../services/reading-sessions/rules";
import { localDateKey, localDateOfKey, startOfLocalDay } from "../../utils/date-utils";
import { log } from "../../utils/log";
import { randomSessionId } from "../../utils/random-id";

/** Below these the live rate swings too far to show; the first page alone can read as 1000 wpm. */
export const LIVE_RATE_MIN_ACTIVE_MS = 30_000;
export const LIVE_RATE_MIN_WORDS = 20;

/** The modes the reading tracker records; listening is recorded from the voice's own log. */
export type ReadingSessionMode = MeasuredReadingMode;

export type TrackerOpts = {
	bookId: string;
	mode: ReadingSessionMode;
	/** Returns the current word position. */
	getPosition: () => number;
	/** Read at write time, not at construction: a tracker built before settings
	 *  resolve would otherwise record null for the whole sitting. */
	getWpmSetting: () => number | null;
	/** Read at write time like the dial, so the row keeps the size the sitting ended at. */
	getFontSize?: () => number | null;
	persist: (row: SessionRow, kind: PersistKind) => void;
	/** Deletes a written row whose sitting was discarded. */
	remove?: (sessionId: string) => void;
	/** A sitting's furthest credited word as it changes; null while it has read nothing (it
	 *  may have opened at a jump's target) or once it is discarded. */
	onFurthestRead?: (sessionId: string, word: number | null) => void;
	/** A sitting's closing row, after it is handed to `persist`. */
	onFinalized?: (row: SessionRow) => void;
	/** True while a menu, popover or sheet covers the text: that time, and the reflow an
	 *  Appearance change causes, is not reading. */
	isOverlayOpen?: () => boolean;
	/** False for a page book: its positions are pages, so a sitting records time with no words or speed. */
	countsWords?: boolean;
	/** Active time below which a sitting is not written; `MIN_DURATION_MS` unless a test shortens it. */
	minDurationMs?: number;
	/** Where a sitting that ends below the floor waits for the book's next burst; without one it is dropped. */
	carry?: CarryStore;
	now?: () => number;
	newId?: () => string;
};

export const POLL_MS = 5_000;
/** Poll gap above this means the timer was throttled/suspended; treat as no
 *  info (don't count as idle, refresh position baseline). */
export const POLL_THROTTLE_GUARD_MS = 15_000;
export const SOFT_IDLE_MS = 3 * 60_000;
export const HEARTBEAT_MS = 30_000;

/** Per-poll-tick word distance above which we treat position movement as a
 *  jump (TOC nav, scrub) rather than reading. Mode-specific because page-mode
 *  page-turns advance roughly one page of words per turn. */
export const JUMP_WORDS_PER_TICK: Record<ReadingSessionMode, number> = {
	scroll: 400, // ~2 screens of phone-font prose per 5s = fast scroll, not jump
	page: 1200, // ~5 default-font pages per 5s = power flipping, not jump
	rsvp: 800, // ~600 WPM cap × 5s = engine ceiling
};

type SessionState = {
	id: string;
	startedAt: number;
	startPos: number;
	lastPos: number;
	/** Ranges read this sitting, disjoint and ascending. A set rather than a
	 *  high-water mark: the reader can leave a gap behind and come back to it,
	 *  and that gap is new reading, not a re-read. */
	readSpans: Span[];
	/** Words the reader may still be credited for, refilled with elapsed time.
	 *  Starts empty so a fling in the first seconds of a sitting earns nothing. */
	creditBudget: number;
	accumulatedActiveMs: number;
	/** Wall-clock ms when current "active" interval began; null = paused. */
	activeSinceMs: number | null;
	lastCheckpointAt: number;
	/** Local day the sitting belongs to: it never spans midnight, so each day keeps its own row. */
	dayKey: string;
	/** A row for this sitting exists, so it must be rewritten (even below the
	 *  noise floor) rather than dropped if it shrinks. */
	hasPersisted: boolean;
	/** Words read when each full SEGMENT_MS of active time closed, ascending. */
	segmentMarks: number[];
	/** The earlier short bursts this sitting continues, as they were before it joined them. */
	carried: SittingCarry | null;
};

/** An inclusive-start, exclusive-end range of word positions. */
type Span = [start: number, end: number];

/** Merge `[start, end)` into a disjoint ascending span list, in place. */
function creditSpan(spans: Span[], start: number, end: number): void {
	if (end <= start) return;
	let first = 0;
	while (first < spans.length && spans[first][1] < start) first++;
	let last = first;
	let mergedStart = start;
	let mergedEnd = end;
	while (last < spans.length && spans[last][0] <= end) {
		mergedStart = Math.min(mergedStart, spans[last][0]);
		mergedEnd = Math.max(mergedEnd, spans[last][1]);
		last++;
	}
	spans.splice(first, last - first, [mergedStart, mergedEnd]);
}

/**
 * Highest word reached by reading this sitting, or null before any reading.
 * Jumps and moving back are not reading, so unlike `lastPos` neither can raise
 * or lower it.
 */
function furthestReadIn(s: SessionState): number | null {
	return s.readSpans[s.readSpans.length - 1]?.[1] ?? null;
}

/** Local midnight ending the day `dayKey`, in the zone the device is in now. */
function endOfDay(dayKey: string): number {
	const start = localDateOfKey(dayKey) ?? new Date();
	return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
}

function wordsReadIn(s: SessionState): number {
	let total = 0;
	for (const [start, end] of s.readSpans) total += end - start;
	return total;
}

function activeMsOf(s: SessionState, now: number): number {
	return s.accumulatedActiveMs + (s.activeSinceMs !== null ? now - s.activeSinceMs : 0);
}

/**
 * Closes every segment the sitting's active time has passed, counting the open
 * interval only up to `lastActivityAt`: time after it may still turn out to be
 * idle. Ticks run every POLL_MS, so a mark lands within one poll of its boundary.
 */
function markSegments(s: SessionState, lastActivityAt: number): void {
	const activeMs =
		s.accumulatedActiveMs +
		(s.activeSinceMs !== null ? Math.max(0, lastActivityAt - s.activeSinceMs) : 0);
	const words = wordsReadIn(s);
	while ((s.segmentMarks.length + 1) * SEGMENT_MS <= activeMs) s.segmentMarks.push(words);
}

/** The wpm of each closed segment, in order; null before the first one closes. */
export function segmentRates(marks: readonly number[]): number[] | null {
	if (marks.length === 0) return null;
	return marks.map((mark, i) =>
		Math.max(0, Math.round((mark - (marks[i - 1] ?? 0)) / (SEGMENT_MS / 60_000))),
	);
}

export class SessionTracker {
	private readonly opts: TrackerOpts;
	private get minDurationMs(): number {
		return this.opts.minDurationMs ?? MIN_DURATION_MS;
	}
	private foreground = true;
	private reading = false;
	private session: SessionState | null = null;
	private lastFurthestRead: { id: string; word: number } | null = null;
	private lastActivityAt: number;
	private overlayWasOpen = false;
	private lastPollAt: number;

	constructor(opts: TrackerOpts) {
		this.opts = opts;
		const now = this.now();
		this.lastActivityAt = now;
		this.lastPollAt = now;
	}

	private now(): number {
		return this.opts.now?.() ?? Date.now();
	}

	private newId(): string {
		return this.opts.newId?.() ?? randomSessionId();
	}

	private get shouldBeActive(): boolean {
		return this.foreground && this.reading;
	}

	setForeground(value: boolean): void {
		if (this.foreground === value) return;
		this.foreground = value;
		this.reconcile();
	}

	setReading(value: boolean): void {
		if (this.reading === value) return;
		this.reading = value;
		this.reconcile();
	}

	markActivity(): void {
		if (!this.shouldBeActive || this.opts.isOverlayOpen?.()) return;
		const now = this.now();
		this.splitAtMidnight(now);
		this.lastActivityAt = now;
		if (!this.session) {
			this.openSession(now);
		} else if (this.session.activeSinceMs === null) {
			this.session.activeSinceMs = now;
		}
	}

	/** A tick driven by activity, for when the interval is throttled (a hidden tab following Quick RSVP). */
	tickIfDue(): void {
		if (this.now() - this.lastPollAt >= POLL_MS) this.tick();
	}

	/** Periodic tick from setInterval (POLL_MS). */
	tick(): void {
		const now = this.now();
		const pollDelta = now - this.lastPollAt;
		this.lastPollAt = now;

		this.splitAtMidnight(now, pollDelta > POLL_THROTTLE_GUARD_MS);
		if (!this.session) return;
		if (!this.shouldBeActive) return;

		if (this.opts.isOverlayOpen?.()) {
			// Moves under a menu are reflow, never credited; reading resumes from where it leaves the text.
			this.session.lastPos = this.opts.getPosition();
			this.settleActive(this.lastActivityAt);
			this.overlayWasOpen = true;
			return;
		}
		if (this.overlayWasOpen) {
			// Closed within the last poll: reading the page it uncovered starts then, not at the next move.
			this.overlayWasOpen = false;
			const closedAt = now - Math.min(pollDelta, POLL_MS);
			this.session.activeSinceMs ??= closedAt;
			this.lastActivityAt = Math.max(this.lastActivityAt, closedAt);
		}

		// A gap above the guard is a suspended timer, not reading time, so it must
		// not refill the budget: returning after ten minutes would otherwise buy
		// enough credit to absorb a chapter-sized skip.
		this.session.creditBudget = refillCredit(
			this.session.creditBudget,
			this.opts.mode,
			this.opts.getWpmSetting(),
			Math.min(pollDelta, POLL_THROTTLE_GUARD_MS),
		);

		// Only the ground actually travelled forward at reading pace is credited.
		// A jump crosses its span without reading it, and moving backwards reads
		// nothing; the range gets credited if and when it is travelled forward.
		const pos = this.opts.getPosition();
		if (pos !== this.session.lastPos) {
			const delta = Math.abs(pos - this.session.lastPos);
			if (delta < JUMP_WORDS_PER_TICK[this.opts.mode]) {
				// Partial credit for a burst larger than the budget: the reader saw
				// the start of the span before outrunning any pace they could read at.
				const spent = spendCredit(this.session.creditBudget, this.session.lastPos, pos);
				if (spent.credited > 0) {
					creditSpan(
						this.session.readSpans,
						this.session.lastPos,
						this.session.lastPos + spent.credited,
					);
					this.session.creditBudget = spent.budget;
				}
			}
			this.session.lastPos = pos;
			this.lastActivityAt = now;
			if (this.session.activeSinceMs === null) {
				this.session.activeSinceMs = now;
			}
			this.notifyFurthestRead();
		}
		markSegments(this.session, this.lastActivityAt);

		// Timer was suspended (screen lock, background throttle). The gap is
		// "no info" — don't count it as active. Settle the active interval up
		// to last known activity and restart fresh from now.
		if (pollDelta > POLL_THROTTLE_GUARD_MS) {
			this.settleActive(this.lastActivityAt);
			this.session.activeSinceMs = now;
			this.lastActivityAt = now;
			return;
		}

		const idleMs = now - this.lastActivityAt;

		// Soft idle: stop accruing time. Cap the active interval at the last
		// known activity rather than now — the grace period between
		// `lastActivityAt` and `SOFT_IDLE_MS` is undecided, and if we hit this
		// branch the user wasn't actually reading during it.
		if (idleMs > SOFT_IDLE_MS) this.settleActive(this.lastActivityAt);

		// Hard end: finalize this sitting. A new sitting opens on next activity.
		if (idleMs > HARD_END_MS) {
			this.finalize();
			return;
		}

		// Heartbeat checkpoint so a crash loses ≤HEARTBEAT_MS.
		if (now - this.session.lastCheckpointAt > HEARTBEAT_MS) {
			const row = this.buildRow(now);
			if (row) {
				this.write(row, "checkpoint");
				this.session.lastCheckpointAt = now;
			}
		}
	}

	/** Undoes travel past `pos` that turned out to be browsing, not reading:
	 *  the sitting must not end, or count words, beyond where reading stopped. */
	rewindTo(pos: number): void {
		this.splitAtMidnight(this.now());
		const s = this.session;
		if (!s || s.lastPos <= pos) return;
		s.lastPos = pos;
		s.readSpans = s.readSpans
			.filter(([start]) => start < pos)
			.map(([start, end]): Span => [start, Math.min(end, pos)]);
		// The earlier bursts this sitting joined were read, not browsed.
		for (const [start, end] of s.carried?.readSpans ?? []) creditSpan(s.readSpans, start, end);
		const words = wordsReadIn(s);
		s.segmentMarks = s.segmentMarks.map((mark) => Math.min(mark, words));
		this.notifyFurthestRead();
		// A heartbeat may already hold the browsed spot; overwrite it now.
		if (s.hasPersisted) {
			const now = this.now();
			const row = this.buildRow(now);
			if (row) this.write(row, "checkpoint");
			s.lastCheckpointAt = now;
		}
	}

	/**
	 * The open sitting's row was deleted on another device. What it held was
	 * deleted on purpose, and the server would refuse the id from now on, so
	 * reading from here goes on in a new sitting rather than the old row.
	 */
	forgetDeleted(ids: ReadonlySet<string>): void {
		const s = this.session;
		if (!s || !ids.has(s.id)) return;
		const now = this.now();
		this.session = {
			id: this.newId(),
			startedAt: now,
			startPos: s.lastPos,
			lastPos: s.lastPos,
			readSpans: [],
			creditBudget: s.creditBudget,
			accumulatedActiveMs: 0,
			activeSinceMs: s.activeSinceMs === null ? null : now,
			lastCheckpointAt: now,
			dayKey: localDateKey(now),
			hasPersisted: false,
			segmentMarks: [],
			carried: null,
		};
		// As for discard: the deleted sitting's reading no longer counts anywhere.
		if (this.lastFurthestRead) this.opts.onFurthestRead?.(this.lastFurthestRead.id, null);
		this.lastFurthestRead = null;
	}

	/** Drops the open sitting, deleting its row if one was already written. */
	discard(): void {
		const s = this.session;
		this.session = null;
		if (s?.hasPersisted) this.opts.remove?.(s.id);
		// Only the burst being discarded was browsing; the bursts it had joined still wait,
		// under a new id once the joined row is deleted, since the server refuses a deleted id.
		if (s?.carried) {
			this.opts.carry?.stash(s.hasPersisted ? { ...s.carried, id: this.newId() } : s.carried);
		}
		this.notifyFurthestRead();
	}

	/** Opens a sitting for reading that happened while the tracker was paused
	 *  (browsing that turned into reading). Only valid with no open sitting;
	 *  the next `setReading(true)` resumes it. */
	backfill({ from, to, activeMs }: { from: number; to: number; activeMs: number }): void {
		if (this.session) return;
		const now = this.now();
		const ms = Math.round(activeMs);
		// The same ceiling live tracking would have allowed for that time.
		const creditable = Math.floor(
			(ms * creditCeilingWpm(this.opts.mode, this.opts.getWpmSetting())) / 60_000 +
				CREDIT_BURST_WORDS,
		);
		const credited = Math.min(Math.max(0, to - from), creditable);
		const fullSegments = Math.floor(ms / SEGMENT_MS);
		// The span was read at one even pace as far as anything can tell.
		const segmentMarks = Array.from({ length: fullSegments }, (_, i) =>
			Math.floor((credited * (i + 1) * SEGMENT_MS) / ms),
		);
		this.session = {
			id: this.newId(),
			startedAt: now - ms,
			startPos: from,
			lastPos: to,
			readSpans: credited > 0 ? [[from, from + credited]] : [],
			creditBudget: 0,
			accumulatedActiveMs: ms,
			activeSinceMs: null,
			lastCheckpointAt: now,
			dayKey: localDateKey(now),
			hasPersisted: false,
			segmentMarks,
			carried: null,
		};
		this.adoptCarry(this.session);
		this.lastActivityAt = now;
		this.notifyFurthestRead();
	}

	/** Terminal write at the natural end of a sitting (unmount, book/mode
	 *  change). Drops below noise floor with an info log. */
	finalize(): void {
		if (!this.session) return;
		const now = this.now();
		this.splitAtMidnight(now);
		if (!this.session) return;
		this.settleActive(now);
		const row = this.buildRow(now);
		if (row) {
			this.write(row, "flush");
		} else if (this.opts.carry) {
			this.stashCarry(this.session);
		} else {
			// Noise floor is deliberate: brief tab-switches, accidental opens,
			// and < MIN_DURATION_MS skims would otherwise pollute stats. Promote
			// the drop to `warn` so the cause of a "missing" session is easy to
			// spot in the console without scanning routine info logs.
			log.warn(
				"reading-session",
				`dropped (noise floor): duration=${this.session.accumulatedActiveMs}ms words=${wordsReadIn(this.session)} (thresholds: ${this.minDurationMs}ms / ${MIN_WORDS} words)`,
			);
		}
		this.session = null;
		// Its row is written; the reader keeps what it read, so a later discard must not retract it.
		this.lastFurthestRead = null;
	}

	private reconcile(): void {
		const now = this.now();
		this.splitAtMidnight(now);
		if (this.shouldBeActive) {
			if (this.session) {
				// Returning to active. If away longer than the hard cap, the prior
				// sitting is over — finalize it and start a new one.
				if (now - this.lastActivityAt > HARD_END_MS) {
					this.finalize();
					this.openSession(now);
					return;
				}
				if (this.session.activeSinceMs === null) {
					this.session.activeSinceMs = now;
					this.lastActivityAt = now;
				}
			} else {
				this.openSession(now);
			}
		} else if (this.session) {
			// Going inactive: settle the open active interval and checkpoint so
			// an app kill while backgrounded preserves the latest state.
			this.settleActive(now);
			const row = this.buildRow(now);
			if (row) {
				this.write(row, "checkpoint");
				this.session.lastCheckpointAt = now;
			}
		}
	}

	private openSession(now: number): void {
		const pos = this.opts.getPosition();
		this.session = {
			id: this.newId(),
			startedAt: now,
			startPos: pos,
			lastPos: pos,
			readSpans: [],
			creditBudget: 0,
			accumulatedActiveMs: 0,
			activeSinceMs: now,
			lastCheckpointAt: now,
			dayKey: localDateKey(now),
			hasPersisted: false,
			segmentMarks: [],
			carried: null,
		};
		this.adoptCarry(this.session);
		this.lastActivityAt = now;
		this.lastPollAt = now;
		this.notifyFurthestRead();
	}

	/** Joins the book's last short burst when it ended close enough before this one started. */
	private adoptCarry(s: SessionState): void {
		const carry = this.opts.carry?.take(this.opts.bookId, s.startedAt);
		if (!carry) return;
		s.id = carry.id;
		s.startedAt = Math.min(carry.startedAt, s.startedAt);
		s.startPos = carry.startPos;
		for (const [start, end] of carry.readSpans) creditSpan(s.readSpans, start, end);
		s.accumulatedActiveMs += carry.accumulatedActiveMs;
		s.carried = carry;
	}

	/** Active time per mode: the carried bursts' plus this burst's, as of `activeMs` in all. */
	private modeActiveMs(s: SessionState, activeMs: number): SittingCarry["modeActiveMs"] {
		const byMode = { ...s.carried?.modeActiveMs };
		const own = activeMs - (s.carried?.accumulatedActiveMs ?? 0);
		byMode[this.opts.mode] = (byMode[this.opts.mode] ?? 0) + Math.max(0, own);
		return byMode;
	}

	/**
	 * A sitting joined across modes is recorded as the mode it spent the most time in;
	 * this burst's mode wins a tie.
	 */
	private rowMode(s: SessionState, activeMs: number): ReadingSessionMode {
		const byMode = this.modeActiveMs(s, activeMs);
		let best = this.opts.mode;
		for (const mode of Object.keys(byMode) as ReadingSessionMode[]) {
			if ((byMode[mode] ?? 0) > (byMode[best] ?? 0)) best = mode;
		}
		return best;
	}

	/** The dial of the sitting's RSVP reading, this burst's or a carried one's. */
	private rsvpDialWpm(s: SessionState): number | null {
		return this.opts.mode === "rsvp" ? this.opts.getWpmSetting() : (s.carried?.rsvpDialWpm ?? null);
	}

	private stashCarry(s: SessionState): void {
		if (s.accumulatedActiveMs <= 0 && s.readSpans.length === 0) return;
		this.opts.carry?.stash({
			id: s.id,
			bookId: this.opts.bookId,
			dayKey: s.dayKey,
			startedAt: s.startedAt,
			startPos: s.startPos,
			readSpans: s.readSpans.map(([start, end]): Span => [start, end]),
			accumulatedActiveMs: s.accumulatedActiveMs,
			modeActiveMs: this.modeActiveMs(s, s.accumulatedActiveMs),
			rsvpDialWpm: this.rsvpDialWpm(s),
			lastActivityAt: this.lastActivityAt,
		});
	}

	/** Adds the open active interval, up to `until`, to the sitting's time and pauses it. */
	private settleActive(until: number): void {
		const s = this.session;
		if (!s || s.activeSinceMs === null) return;
		s.accumulatedActiveMs += Math.max(0, until - s.activeSinceMs);
		s.activeSinceMs = null;
	}

	/**
	 * Closes a sitting whose local day is over, so each day keeps its own row: a
	 * row spanning midnight would move its reading, and the day's end position,
	 * into the next day, and yesterday's met target would come undone.
	 *
	 * Reading straight through midnight goes on in a new sitting from the same
	 * spot. Otherwise (paused, idle or the timer suspended) the old sitting gets
	 * no time after its last activity, and the next activity opens a new one.
	 * Comparing day keys also covers several midnights and a time zone change.
	 */
	private splitAtMidnight(now: number, suspended = false): void {
		const s = this.session;
		if (!s) return;
		const today = localDateKey(now);
		if (today === s.dayKey) return;
		const dayEnd = endOfDay(s.dayKey);
		// The clock or zone moved back a day (flying west, a clock correction): no
		// midnight passed, and `now` is earlier than the sitting's own times.
		const wentBack = today < s.dayKey;
		const readingThrough =
			!suspended && s.activeSinceMs !== null && now - this.lastActivityAt <= SOFT_IDLE_MS;
		let endedAt: number | undefined;
		if (wentBack) {
			this.settleActive(this.lastActivityAt);
		} else if (readingThrough) {
			this.settleActive(dayEnd);
			endedAt = dayEnd - 1;
		} else {
			this.settleActive(Math.min(dayEnd, this.lastActivityAt));
		}
		// Built at `now` so updatedAt is real for sync; endedAt stays within the sitting's day.
		const row = this.buildRow(now, endedAt);
		if (row) this.write(row, "flush");
		this.session = null;
		// Written: the reader keeps what it read, as after finalize.
		this.lastFurthestRead = null;
		if (!readingThrough) return;
		const start = Math.max(startOfLocalDay(now), Math.min(dayEnd, now));
		this.session = {
			id: this.newId(),
			startedAt: start,
			startPos: s.lastPos,
			lastPos: s.lastPos,
			readSpans: [],
			creditBudget: s.creditBudget,
			accumulatedActiveMs: 0,
			activeSinceMs: start,
			lastCheckpointAt: now,
			dayKey: today,
			hasPersisted: false,
			segmentMarks: [],
			carried: null,
		};
		this.lastActivityAt = Math.min(this.lastActivityAt, now);
	}

	private notifyFurthestRead(): void {
		const s = this.session;
		const last = this.lastFurthestRead;
		const word = s ? furthestReadIn(s) : null;
		if (word === null) {
			if (last) this.opts.onFurthestRead?.(last.id, null);
			this.lastFurthestRead = null;
			return;
		}
		if (s === null || (last?.id === s.id && last.word === word)) return;
		this.lastFurthestRead = { id: s.id, word };
		this.opts.onFurthestRead?.(s.id, word);
	}

	private write(row: SessionRow, kind: "checkpoint" | "flush"): void {
		if (this.session) this.session.hasPersisted = true;
		this.opts.persist(row, kind);
		if (kind === "flush") this.opts.onFinalized?.(row);
	}

	private buildRow(now: number, endedAt?: number): SessionRow | null {
		const s = this.session;
		if (!s) return null;
		const finalActiveMs = activeMsOf(s, now);
		markSegments(s, this.lastActivityAt);
		const countsWords = this.opts.countsWords !== false;
		const wordsRead = countsWords ? wordsReadIn(s) : 0;
		if (
			!s.hasPersisted &&
			(finalActiveMs < this.minDurationMs || (countsWords && wordsRead < MIN_WORDS))
		) {
			return null;
		}
		// On an in-place book switch the reader clears its position ref before this
		// runs, so re-reading it would record the outgoing session as ending at 0.
		const endPos = s.lastPos;
		const furthestRead = furthestReadIn(s);
		const computedWpm =
			finalActiveMs > 1000 ? Math.round(wordsRead / (finalActiveMs / 60_000)) : null;
		const mode = this.rowMode(s, finalActiveMs);
		const wasCapped = mode !== "rsvp" && computedWpm !== null && computedWpm > SANE_WPM_CEILING;
		const wpmAvg = !countsWords
			? null
			: mode === "rsvp"
				? this.rsvpDialWpm(s)
				: wasCapped
					? null
					: computedWpm;
		return {
			id: s.id,
			bookId: this.opts.bookId,
			mode,
			startedAt: s.startedAt,
			// While paused, reading stopped at the last activity, not at the moment
			// the sitting happens to be written. Backgrounding overnight and
			// returning would otherwise stamp a ten-hour session that then gets
			// smeared across hours nobody read in.
			endedAt:
				endedAt ??
				Math.min(s.activeSinceMs !== null ? now : this.lastActivityAt, endOfDay(s.dayKey) - 1),
			durationMs: finalActiveMs,
			wordsRead,
			startWord: wordPos(s.startPos),
			endWord: wordPos(endPos),
			furthestWord: furthestRead === null ? null : wordPos(furthestRead),
			wpmAvg,
			fontSize: this.opts.getFontSize?.() ?? null,
			segmentWpm: countsWords ? segmentRates(s.segmentMarks) : null,
			updatedAt: now,
		};
	}

	/** Test-only inspection of internal state. */
	_inspect() {
		return {
			hasSession: this.session !== null,
			sessionId: this.session?.id ?? null,
			activeSinceMs: this.session?.activeSinceMs ?? null,
			accumulatedActiveMs: this.session?.accumulatedActiveMs ?? 0,
			wordsAccumulated: this.session ? wordsReadIn(this.session) : 0,
			foreground: this.foreground,
			reading: this.reading,
			lastActivityAt: this.lastActivityAt,
		};
	}

	/** The sitting's wpm so far, as its row would record it; null while too short to mean anything. */
	getLiveRate(): number | null {
		const s = this.session;
		if (!s || this.opts.countsWords === false) return null;
		const now = this.now();
		const activeMs = activeMsOf(s, now);
		const words = wordsReadIn(s);
		if (activeMs < LIVE_RATE_MIN_ACTIVE_MS || words < LIVE_RATE_MIN_WORDS) return null;
		const wpm = Math.round(words / (activeMs / 60_000));
		return wpm > SANE_WPM_CEILING ? null : wpm;
	}

	/** Snapshot for the on-screen debug badge. Computes the *currently
	 *  accruing* duration (includes the open active interval) so the badge
	 *  ticks visibly while the user reads. */
	getDebugSnapshot(): DebugSnapshot {
		const now = this.now();
		const s = this.session;
		if (!s) {
			return {
				hasSession: false,
				durationMs: 0,
				wordsAccumulated: 0,
				paused: true,
				foreground: this.foreground,
				reading: this.reading,
				msSinceLastActivity: now - this.lastActivityAt,
			};
		}
		const durationMs =
			s.accumulatedActiveMs + (s.activeSinceMs !== null ? now - s.activeSinceMs : 0);
		return {
			hasSession: true,
			durationMs,
			wordsAccumulated: wordsReadIn(s),
			paused: s.activeSinceMs === null,
			foreground: this.foreground,
			reading: this.reading,
			msSinceLastActivity: now - this.lastActivityAt,
		};
	}
}

export type DebugSnapshot = {
	hasSession: boolean;
	durationMs: number;
	wordsAccumulated: number;
	paused: boolean;
	foreground: boolean;
	reading: boolean;
	msSinceLastActivity: number;
};
