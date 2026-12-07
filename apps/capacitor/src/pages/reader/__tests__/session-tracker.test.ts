/** biome-ignore-all lint/style/noNonNullAssertion: test fixture array access */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	HARD_END_MS,
	MIN_DURATION_MS,
	type SessionRow,
} from "../../../services/reading-sessions/rules";
import { log } from "../../../utils/log";
import {
	HEARTBEAT_MS,
	LIVE_RATE_MIN_ACTIVE_MS,
	LIVE_RATE_MIN_WORDS,
	POLL_MS,
	SessionTracker,
	SOFT_IDLE_MS,
} from "../session-tracker";

// Most cases here are about tracking mechanics over short sittings; the real
// one-minute floor has its own test.
const TEST_FLOOR_MS = 5_000;

function setup(opts?: {
	mode?: "scroll" | "page" | "rsvp";
	wpm?: number | null;
	initialPos?: number;
	minDurationMs?: number;
	countsWords?: boolean;
}) {
	let isOverlayOpen = false;
	let clock = 1_000_000; // arbitrary epoch ms
	let position = opts?.initialPos ?? 0;
	let wpm: number | null = opts?.wpm === undefined ? 250 : opts.wpm;
	let idCounter = 0;
	const persisted: Array<{ row: SessionRow; kind: "checkpoint" | "flush" }> = [];
	const furthest: Array<[id: string, word: number | null]> = [];
	const removed: string[] = [];
	const finalized: SessionRow[] = [];

	const tracker = new SessionTracker({
		bookId: "book1",
		mode: opts?.mode ?? "scroll",
		getPosition: () => position,
		getWpmSetting: () => wpm,
		persist: (row, kind) => persisted.push({ row, kind }),
		onFurthestRead: (id, word) => furthest.push([id, word]),
		remove: (id) => removed.push(id),
		onFinalized: (row) => finalized.push(row),
		minDurationMs: opts?.minDurationMs ?? TEST_FLOOR_MS,
		countsWords: opts?.countsWords,
		isOverlayOpen: () => isOverlayOpen,
		now: () => clock,
		newId: () => `id${++idCounter}`,
	});

	return {
		tracker,
		persisted,
		furthest,
		removed,
		finalized,
		advance(ms: number) {
			clock += ms;
		},
		setClock(ms: number) {
			clock = ms;
		},
		movePosition(delta: number) {
			position += delta;
		},
		setPosition(p: number) {
			position = p;
		},
		setWpm(value: number | null) {
			wpm = value;
		},
		setOverlayOpen(value: boolean) {
			isOverlayOpen = value;
		},
		get clock() {
			return clock;
		},
	};
}

describe("SessionTracker", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("opens session on setReading(true) and accumulates active time", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		// Move position so word count clears MIN_WORDS.
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(1);
		expect(env.persisted[0]!.kind).toBe("flush");
		expect(env.persisted[0]!.row.durationMs).toBe(30_000);
		expect(env.persisted[0]!.row.wordsRead).toBe(20);
		expect(env.persisted[0]!.row.bookId).toBe("book1");
	});

	it("records nothing for a visit spent in menus, reflow moves and taps included", () => {
		const env = setup({ minDurationMs: MIN_DURATION_MS });
		env.tracker.setReading(true);
		env.setOverlayOpen(true);
		for (let t = 0; t < 90_000; t += POLL_MS) {
			env.advance(POLL_MS);
			// An Appearance change reflows the page and nudges the reading word.
			env.movePosition(t % 2 === 0 ? 33 : -30);
			env.tracker.markActivity();
			env.tracker.tick();
		}
		env.setOverlayOpen(false);
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(0);
	});

	it("leaves menu time and reflow out of a sitting read around it", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(POLL_MS);
		env.movePosition(20);
		env.tracker.tick();
		env.setOverlayOpen(true);
		for (let t = 0; t < 60_000; t += POLL_MS) {
			env.advance(POLL_MS);
			env.movePosition(30);
			env.tracker.markActivity();
			env.tracker.tick();
		}
		env.setOverlayOpen(false);
		env.advance(POLL_MS);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(40);
		expect(env.persisted.at(-1)!.row.durationMs).toBe(2 * POLL_MS);
	});

	it("hands only a sitting's closing row to onFinalized", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.setForeground(false);
		env.tracker.setForeground(true);
		expect(env.finalized).toHaveLength(0);
		env.advance(10_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		env.tracker.finalize();
		expect(env.finalized).toHaveLength(1);
		expect(env.finalized[0]).toEqual(env.persisted.at(-1)!.row);
	});

	it("drops session below MIN_DURATION", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(TEST_FLOOR_MS - 1);
		env.movePosition(20);
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(0);
	});

	// A real sitting is a minute of reading: opening a book and glancing at it records nothing.
	it("writes nothing for a sitting under a minute at the real floor, and a row past it", () => {
		const short = setup({ minDurationMs: MIN_DURATION_MS });
		short.tracker.setReading(true);
		short.advance(50_000);
		short.movePosition(40);
		short.tracker.tick();
		short.tracker.finalize();
		expect(MIN_DURATION_MS).toBe(60_000);
		expect(short.persisted).toHaveLength(0);

		const real = setup({ minDurationMs: MIN_DURATION_MS });
		real.tracker.setReading(true);
		real.advance(61_000);
		real.movePosition(40);
		real.tracker.tick();
		real.tracker.finalize();
		expect(real.persisted.at(-1)?.kind).toBe("flush");
	});

	it("drops session below MIN_WORDS", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(2); // below MIN_WORDS=5
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(0);
	});

	it("excludes foreground=false time from active duration", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(20_000);
		env.tracker.setForeground(false); // background
		env.advance(60_000); // 60s in background, must not count
		env.tracker.setForeground(true);
		env.advance(10_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.durationMs).toBe(30_000);
	});

	it("checkpoints on transition to background (preserves data if app killed)", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		const beforeBg = env.persisted.length;
		env.tracker.setForeground(false);
		expect(env.persisted.length).toBeGreaterThan(beforeBg);
		expect(env.persisted.at(-1)!.kind).toBe("checkpoint");
		expect(env.persisted.at(-1)!.row.durationMs).toBe(30_000);
	});

	it("soft-idle pauses time accrual but keeps session alive", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		// Idle for > SOFT_IDLE_MS, ticking periodically.
		for (let elapsed = 0; elapsed < SOFT_IDLE_MS + POLL_MS; elapsed += POLL_MS) {
			env.advance(POLL_MS);
			env.tracker.tick();
		}
		expect(env.tracker._inspect().hasSession).toBe(true);
		expect(env.tracker._inspect().activeSinceMs).toBeNull();
		// Resume on activity.
		env.tracker.markActivity();
		expect(env.tracker._inspect().activeSinceMs).not.toBeNull();
		env.advance(10_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		// 30s before idle + 10s after resume = 40s; idle gap excluded.
		expect(env.persisted.at(-1)!.row.durationMs).toBe(40_000);
	});

	it("hard-ends after HARD_END_MS without activity", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		// Tick past HARD_END_MS with no activity.
		for (let elapsed = 0; elapsed < HARD_END_MS + POLL_MS; elapsed += POLL_MS) {
			env.advance(POLL_MS);
			env.tracker.tick();
		}
		expect(env.tracker._inspect().hasSession).toBe(false);
		// Final row was written by the hard-end finalize path.
		expect(env.persisted.some((p) => p.kind === "flush")).toBe(true);
	});

	it("opens a fresh session on activity after hard-end", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		for (let elapsed = 0; elapsed < HARD_END_MS + POLL_MS; elapsed += POLL_MS) {
			env.advance(POLL_MS);
			env.tracker.tick();
		}
		const firstId = env.persisted.find((p) => p.kind === "flush")!.row.id;
		env.tracker.markActivity();
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		const secondFlush = env.persisted.filter((p) => p.kind === "flush").pop()!;
		expect(secondFlush.row.id).not.toBe(firstId);
		expect(secondFlush.row.durationMs).toBe(20_000);
	});

	it("returning to foreground after >HARD_END_MS finalizes old + opens new", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.setForeground(false);
		env.advance(HARD_END_MS + 60_000); // long background
		env.tracker.setForeground(true);
		const firstId = env.persisted.find((p) => p.kind === "flush")!.row.id;
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		const secondFlush = env.persisted.filter((p) => p.kind === "flush").pop()!;
		expect(secondFlush.row.id).not.toBe(firstId);
		expect(secondFlush.row.durationMs).toBe(20_000);
	});

	it("returning to foreground within HARD_END_MS resumes same session", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		const sessionId = env.tracker._inspect().sessionId;
		env.tracker.setForeground(false);
		env.advance(60_000); // 1 min background
		env.tracker.setForeground(true);
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		// One flush row, same id.
		const flushes = env.persisted.filter((p) => p.kind === "flush");
		expect(flushes).toHaveLength(1);
		expect(flushes[0]!.row.id).toBe(sessionId);
		// 30s + 20s, background excluded.
		expect(flushes[0]!.row.durationMs).toBe(50_000);
	});

	it("treats large poll gaps as throttled timer (no spurious idle)", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		// Simulate setInterval not firing for 5 minutes (screen lock).
		env.advance(SOFT_IDLE_MS + 60_000);
		env.tracker.tick(); // first tick after wake; pollDelta >> guard
		// Session must still be alive and not soft-paused.
		expect(env.tracker._inspect().hasSession).toBe(true);
		expect(env.tracker._inspect().activeSinceMs).not.toBeNull();
		// Time accrued = pre-gap only; gap itself doesn't count.
		// Continue reading for 20s.
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		// 30s pre-gap + ~20s after; the throttled-tick path resets activeSinceMs
		// to the tick time, so the gap itself contributes 0.
		const row = env.persisted.at(-1)!.row;
		expect(row.durationMs).toBeGreaterThanOrEqual(45_000);
		expect(row.durationMs).toBeLessThanOrEqual(55_000);
	});

	it("issues a heartbeat checkpoint at HEARTBEAT_MS intervals", () => {
		const env = setup();
		env.tracker.setReading(true);
		// Need MIN_WORDS reached before checkpoint writes.
		env.movePosition(20);
		for (let elapsed = 0; elapsed <= HEARTBEAT_MS * 3; elapsed += POLL_MS) {
			env.advance(POLL_MS);
			env.movePosition(1); // 1 word per tick to keep activity fresh
			env.tracker.tick();
		}
		const checkpoints = env.persisted.filter((p) => p.kind === "checkpoint");
		expect(checkpoints.length).toBeGreaterThanOrEqual(2);
		// All checkpoints share the same session id (one row per sitting).
		const ids = new Set(checkpoints.map((c) => c.row.id));
		expect(ids.size).toBe(1);
	});

	it("counts position progress as activity (long-paragraph reader)", () => {
		// User scrolls a tiny amount every 2 min — without markActivity, the
		// position-polling path must still keep the session alive.
		const env = setup();
		env.tracker.setReading(true);
		// 2 min, then small scroll, repeat. Each scroll within SOFT_IDLE_MS.
		for (let i = 0; i < 5; i++) {
			env.advance(2 * 60_000);
			env.movePosition(10); // 10 words; below jump threshold (scroll = 200)
			env.tracker.tick();
		}
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(row.durationMs).toBe(10 * 60_000);
		expect(row.wordsRead).toBe(50);
	});

	it("does not count jump-sized position changes as words", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(500); // jump (> scroll threshold 200 words)
		env.tracker.tick();
		// Words not counted from the jump → below MIN_WORDS.
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(0);
	});

	it("does not absorb the skipped span on the tick after a jump", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(5000); // jump, far above the scroll threshold of 400
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(20);
	});

	it("keeps words read before a jump as well as after it", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(5000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(120);
	});

	it("does not re-credit a range already read when the user jumps back over it", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		for (let i = 0; i < 3; i++) {
			env.movePosition(50);
			env.tracker.tick();
			env.advance(POLL_MS);
		}
		env.setPosition(0); // scrub back to the start
		env.tracker.tick();
		for (let i = 0; i < 3; i++) {
			env.advance(POLL_MS);
			env.movePosition(50);
			env.tracker.tick();
		}
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(150);
	});

	it("keeps crediting after peeking ahead and scrubbing back", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(50);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(40_000); // peek at the end
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(50); // scrub back to where reading stopped
		env.tracker.tick();
		for (let i = 0; i < 9; i++) {
			env.advance(POLL_MS);
			env.movePosition(50);
			env.tracker.tick();
		}
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(500);
	});

	it("credits a range read after having been skipped past earlier", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(50); // read [0, 50]
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(5000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(50); // read [5000, 5050]
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(1000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(50); // read [1000, 1050], never seen before
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(150);
	});

	it("does not re-credit a range on a jump back into it", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		for (let i = 0; i < 3; i++) {
			env.movePosition(50);
			env.tracker.tick();
			env.advance(POLL_MS);
		}
		env.setPosition(0);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(100); // re-reads [0, 100], already credited
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(5000);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(150);
	});

	it("treats movement exactly at the threshold as a jump", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(400); // exactly JUMP_WORDS_PER_TICK.scroll
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(20);
	});

	it("credits each segment across several jumps in one sitting", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(2000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(50);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.setPosition(5000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(70);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(220);
	});

	it("keeps the closed segment when a jump is followed straight by finalize", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(5000);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(100);
	});

	it("never reports fewer words at flush than at the preceding checkpoint", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		env.advance(HEARTBEAT_MS + POLL_MS);
		env.movePosition(20);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(5000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(30);
		env.tracker.tick();
		env.tracker.finalize();
		const checkpoint = env.persisted.find((p) => p.kind === "checkpoint");
		const flush = env.persisted.at(-1)!;
		expect(checkpoint).toBeDefined();
		expect(flush.kind).toBe("flush");
		expect(flush.row.wordsRead).toBeGreaterThanOrEqual(checkpoint!.row.wordsRead);
		expect(flush.row.wordsRead).toBe(150);
	});

	it("discards a jump-sized span that appeared while the poll timer was suspended", () => {
		// The threshold is per-tick, so a long poll gap makes ordinary reading
		// indistinguishable from a jump and the span is not credited. Undercounts
		// rather than inflating, which is the safer direction for a stat.
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		env.advance(60_000);
		env.movePosition(1000);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(50);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(150);
	});

	// The app being backgrounded overnight used to stamp the session as ending
	// when the user came back, producing a ten-hour row holding twenty minutes of
	// reading, which the hour histogram then smeared across the night.
	it("ends a backgrounded sitting at the last activity, not when the user returns", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		const lastActivity = env.clock;

		env.tracker.setForeground(false);
		env.advance(10 * 60 * 60_000);
		env.tracker.setForeground(true);

		const flushed = env.persisted.filter((p) => p.kind === "flush").at(-1);
		expect(flushed?.row.endedAt).toBe(lastActivity);
		expect((flushed?.row.endedAt ?? 0) - (flushed?.row.startedAt ?? 0)).toBeLessThan(HARD_END_MS);
	});

	it("ends an active sitting at the moment it is written", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(100);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.endedAt).toBe(env.clock);
	});

	it("ends at the last observed position, not at whatever the reader reports later", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(300);
		env.tracker.tick();
		env.advance(POLL_MS);
		env.movePosition(200);
		env.tracker.tick();

		env.setPosition(0); // the reader's ref is cleared on book switch
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.endWord).toBe(500);
	});

	it("reads the rsvp target when the row is written, not when the tracker was built", () => {
		const env = setup({ mode: "rsvp", wpm: null });
		env.tracker.setReading(true);
		env.advance(60_000);
		env.movePosition(100);
		env.setWpm(400); // settings resolve mid-sitting
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wpmAvg).toBe(400);
	});

	it("stores wpmSetting for rsvp mode, computed wpm for scroll", () => {
		const env = setup({ mode: "rsvp", wpm: 300 });
		env.tracker.setReading(true);
		env.advance(60_000);
		env.movePosition(100); // 100 words
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wpmAvg).toBe(300);

		const env2 = setup({ mode: "scroll" });
		env2.tracker.setReading(true);
		env2.advance(60_000);
		env2.movePosition(100); // 100 words in 60s = 100 WPM
		env2.tracker.tick();
		env2.tracker.finalize();
		expect(env2.persisted.at(-1)!.row.wpmAvg).toBe(100);
	});

	it("RSVP pause (via setReading=false on RSVP) pauses session", () => {
		const env = setup({ mode: "rsvp", wpm: 300 });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.setReading(false); // RSVP paused
		env.advance(60_000); // 1 min paused — must not count
		env.tracker.setReading(true);
		env.advance(10_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.durationMs).toBe(30_000);
	});

	it("finalize on already-finalized tracker is a no-op", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(20);
		env.tracker.tick();
		env.tracker.finalize();
		const count = env.persisted.length;
		env.tracker.finalize();
		expect(env.persisted.length).toBe(count);
	});
});

describe("SessionTracker for a page book", () => {
	const PAGE = 1000;

	it("counts ten minutes of page turns at comic pace as time, with no words or speed", () => {
		const env = setup({ mode: "page", countsWords: false, minDurationMs: MIN_DURATION_MS });
		env.tracker.setReading(true);
		for (let t = 0; t < 10 * 60_000; t += POLL_MS) {
			env.advance(POLL_MS);
			if (t % 20_000 === 0) env.movePosition(PAGE);
			env.tracker.tick();
			expect(env.tracker.getLiveRate()).toBeNull();
		}
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(row.durationMs).toBe(10 * 60_000);
		expect(row.wordsRead).toBe(0);
		expect(row.wpmAvg).toBeNull();
		expect(row.segmentWpm).toBeNull();
	});

	it("still drops a glance under the duration floor", () => {
		const env = setup({ mode: "page", countsWords: false, minDurationMs: MIN_DURATION_MS });
		env.tracker.setReading(true);
		env.advance(50_000);
		env.movePosition(PAGE);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(0);
	});
});

describe("SessionTracker credit budget", () => {
	it("throttles rsvp to the configured dial rather than the flat ceiling", () => {
		// Dial of 100 wpm. Moving 100 words per 5s tick is 1200 wpm, far past
		// anything the engine can deliver at that setting.
		const env = setup({ mode: "rsvp", wpm: 100 });
		env.tracker.setReading(true);
		env.advance(20_000);
		for (let i = 0; i < 6; i++) {
			env.movePosition(100);
			env.tracker.tick();
			env.advance(POLL_MS);
		}
		env.tracker.finalize();
		const words = env.persisted.at(-1)!.row.wordsRead;
		// Ignoring the dial and using the 800 ceiling would credit several times this.
		expect(words).toBeLessThan(120);
		expect(words).toBeGreaterThan(0);
	});

	it("caps what an idle stretch banks, so a later fling cannot spend it all", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();
		// Five minutes of stillness. The budget refills the whole time and must
		// stop at the burst capacity rather than banking 4000 words.
		for (let i = 0; i < 60; i++) {
			env.advance(POLL_MS);
			env.tracker.tick();
		}
		for (let i = 0; i < 5; i++) {
			env.advance(POLL_MS);
			env.movePosition(399);
			env.tracker.tick();
		}
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBeLessThan(1000);
	});

	it("does not bank credit while backgrounded", () => {
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(20_000);
		env.movePosition(20);
		env.tracker.tick();

		// The poll interval keeps firing in the background; only the active gate
		// stops it. Refilling there would hand the return-fling a full bucket.
		env.tracker.setForeground(false);
		for (let i = 0; i < 60; i++) {
			env.advance(POLL_MS);
			env.tracker.tick();
		}
		env.tracker.setForeground(true);

		env.advance(POLL_MS);
		env.movePosition(399);
		env.tracker.tick();
		env.tracker.finalize();
		// One tick's worth of refill plus the throttle-guard allowance, not 500.
		expect(env.persisted.at(-1)!.row.wordsRead).toBeLessThan(320);
	});

	it("credits whole words without overdrawing the budget", () => {
		// 10s of lead-in buys 133.33 words. Rounding up would credit 134 and drive
		// the budget negative.
		const env = setup({ mode: "scroll" });
		env.tracker.setReading(true);
		env.advance(10_000);
		env.movePosition(399);
		env.tracker.tick();
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.wordsRead).toBe(133);
	});
	it("rewindTo clips the sitting back to where browsing started", () => {
		const env = setup({ initialPos: 1_000 });
		env.tracker.setReading(true);
		for (let i = 0; i < 6; i++) {
			env.advance(POLL_MS);
			env.movePosition(50);
			env.tracker.tick();
		}
		env.tracker.rewindTo(1_200);
		env.tracker.setReading(false);
		const row = env.persisted.at(-1)!.row;
		expect(row.endWord).toBe(1_200);
		expect(row.wordsRead).toBe(200);
	});

	it("rewindTo ignores a position at or past the sitting's end", () => {
		const env = setup({ initialPos: 1_000 });
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(100);
		env.tracker.tick();
		env.tracker.rewindTo(5_000);
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.endWord).toBe(1_100);
	});
	it("backfill opens a sitting for reading done while paused, resumed on setReading", () => {
		const env = setup({ initialPos: 5_000 });
		env.tracker.backfill({ from: 5_000, to: 5_400, activeMs: 150_000 });
		env.tracker.setReading(true);
		env.advance(30_000);
		env.setPosition(5_500);
		env.tracker.tick();
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(row.startWord).toBe(5_000);
		expect(row.durationMs).toBe(180_000);
		expect(row.wordsRead).toBe(500);
		expect(env.persisted.filter((p) => p.kind === "flush")).toHaveLength(1);
	});

	it("backfill is a no-op while a sitting is open", () => {
		const env = setup({ initialPos: 1_000 });
		env.tracker.setReading(true);
		env.advance(30_000);
		env.movePosition(50);
		env.tracker.tick();
		env.tracker.backfill({ from: 9_000, to: 9_500, activeMs: 150_000 });
		env.tracker.finalize();
		expect(env.persisted.at(-1)!.row.startWord).toBe(1_000);
	});
	it("backfill credits no more than live tracking would have", () => {
		const env = setup({ initialPos: 5_000 });
		// 60 s at the 800 WPM scroll ceiling plus the 500-word burst.
		env.tracker.backfill({ from: 5_000, to: 9_000, activeMs: 60_000 });
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(row.wordsRead).toBe(1_300);
		expect(row.endWord).toBe(9_000);
	});

	it("backfill stores whole milliseconds for a fractional duration", () => {
		const env = setup({ initialPos: 5_000 });
		env.tracker.backfill({ from: 5_000, to: 5_400, activeMs: 150_000.6 });
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(Number.isInteger(row.durationMs)).toBe(true);
		expect(Number.isInteger(row.startedAt)).toBe(true);
	});

	it("discard drops the sitting without writing it", () => {
		const env = setup({ initialPos: 5_000 });
		env.tracker.backfill({ from: 5_000, to: 5_400, activeMs: 150_000 });
		env.tracker.discard();
		env.tracker.finalize();
		expect(env.persisted).toHaveLength(0);
	});

	it("rewindTo overwrites an already-written checkpoint, even below the noise floor", () => {
		const env = setup({ initialPos: 10_000 });
		env.tracker.setReading(true);
		for (let i = 0; i < 8; i++) {
			env.advance(POLL_MS);
			env.movePosition(60);
			env.tracker.tick();
		}
		const checkpoints = env.persisted.filter((p) => p.kind === "checkpoint");
		expect(checkpoints.at(-1)!.row.endWord).toBeGreaterThan(10_000);
		env.tracker.rewindTo(10_000);
		const rewound = env.persisted.at(-1)!.row;
		expect(rewound.id).toBe(checkpoints.at(-1)!.row.id);
		expect(rewound.endWord).toBe(10_000);
		expect(rewound.wordsRead).toBe(0);
	});

	it("rewindTo keeps spans that started before the rewind point", () => {
		const env = setup({ initialPos: 1_000 });
		env.tracker.setReading(true);
		for (let i = 0; i < 4; i++) {
			env.advance(POLL_MS);
			env.movePosition(50);
			env.tracker.tick();
		}
		// Back past the start, then forward again: two separate spans.
		env.setPosition(500);
		env.advance(POLL_MS);
		env.tracker.tick();
		for (let i = 0; i < 2; i++) {
			env.advance(POLL_MS);
			env.movePosition(50);
			env.tracker.tick();
		}
		// A jump past both spans, then browsing is recognised.
		env.setPosition(1_400);
		env.advance(POLL_MS);
		env.tracker.tick();
		env.tracker.rewindTo(1_100);
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(row.endWord).toBe(1_100);
		expect(row.wordsRead).toBe(200);
	});
});

describe("SessionTracker furthest word", () => {
	/** Reads `words` per poll for `ticks` polls, slow enough to be credited in full. */
	function read(env: ReturnType<typeof setup>, ticks: number, words = 10) {
		for (let i = 0; i < ticks; i++) {
			env.advance(POLL_MS);
			env.movePosition(words);
			env.tracker.tick();
		}
	}

	it("records how far reading got, not where a jump or moving back left the sitting", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, 4);
		env.setPosition(5_000);
		env.advance(POLL_MS);
		env.tracker.tick();
		env.setPosition(10);
		env.advance(POLL_MS);
		env.tracker.tick();
		env.tracker.finalize();
		const row = env.persisted.at(-1)!.row;
		expect(row.endWord).toBe(10);
		expect(row.furthestWord).toBe(40);
		expect(env.furthest.at(-1)).toEqual(["id1", 40]);
	});

	it("reports nothing for a sitting that has read nothing, such as one opened at a jump's target", () => {
		const env = setup({ initialPos: 300 });
		env.tracker.setReading(true);
		env.advance(POLL_MS);
		env.tracker.tick();
		expect(env.furthest).toEqual([]);
		read(env, 2);
		expect(env.furthest.at(-1)).toEqual(["id1", 320]);
	});

	it("follows a rewind back, and a discard takes the sitting's reading back", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, 4);
		env.tracker.rewindTo(15);
		expect(env.furthest.at(-1)).toEqual(["id1", 15]);
		env.tracker.discard();
		expect(env.furthest.at(-1)).toEqual(["id1", null]);
	});

	it("never retracts a finalized sitting", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, 4);
		env.tracker.finalize();
		const calls = env.furthest.length;
		env.tracker.discard();
		expect(env.furthest).toHaveLength(calls);
	});
});

describe("SessionTracker at midnight", () => {
	it("closes the sitting before midnight and goes on in a new one from the same spot", () => {
		const env = setup();
		const midnight = new Date(2026, 2, 2).getTime();
		env.setClock(midnight - 60_000);
		env.tracker.setReading(true);
		for (let i = 0; i < 16; i++) {
			env.advance(POLL_MS);
			env.movePosition(10);
			env.tracker.tick();
		}
		env.tracker.finalize();

		const flushes = env.persisted.filter((p) => p.kind === "flush").map((p) => p.row);
		expect(flushes).toHaveLength(2);
		const [before, after] = flushes;
		expect(before!.endedAt).toBeLessThan(midnight);
		expect(before!.durationMs).toBe(60_000);
		expect(after!.id).not.toBe(before!.id);
		expect(after!.startedAt).toBe(midnight);
		expect(after!.startWord).toBe(before!.endWord);
		expect(after!.furthestWord).toBe(160);
		expect(before!.wordsRead + after!.wordsRead).toBe(160);
	});

	it("keeps a sitting paused over midnight out of the new day", () => {
		const env = setup();
		const midnight = new Date(2026, 2, 2).getTime();
		env.setClock(midnight - 120_000);
		env.tracker.setReading(true);
		for (let i = 0; i < 6; i++) {
			env.advance(POLL_MS);
			env.movePosition(10);
			env.tracker.tick();
		}
		env.tracker.setForeground(false);
		env.setClock(midnight + 60_000);
		env.tracker.setForeground(true);
		env.tracker.finalize();
		const rows = env.persisted.map((p) => p.row);
		const first = rows.filter((r) => r.id === "id1");
		expect(first.every((r) => r.endedAt < midnight)).toBe(true);
		expect(first.at(-1)!.furthestWord).toBe(60);
	});
});

describe("SessionTracker round 2", () => {
	const midnight = new Date(2026, 2, 2).getTime();

	function readAt(env: ReturnType<typeof setup>, ticks: number) {
		for (let i = 0; i < ticks; i++) {
			env.advance(POLL_MS);
			env.movePosition(10);
			env.tracker.tick();
		}
	}

	it("gives a sitting no time after its last activity when the timer slept through midnight", () => {
		const env = setup();
		env.setClock(midnight - 30 * 60_000);
		env.tracker.setReading(true);
		readAt(env, 12);
		env.setClock(midnight + 30 * 60_000);
		env.tracker.tick();
		const [row] = env.persisted.filter((p) => p.kind === "flush").map((p) => p.row);
		expect(row!.durationMs).toBe(60_000);
		expect(row!.endedAt).toBeLessThan(midnight);
		// No sitting runs on: the next activity opens one, starting then.
		expect(env.tracker._inspect().hasSession).toBe(false);
		env.advance(60_000);
		env.tracker.markActivity();
		readAt(env, 2);
		env.tracker.finalize();
		const next = env.persisted.at(-1)!.row;
		expect(next.startedAt).toBe(midnight + 31 * 60_000);
	});

	it("keeps a sitting over several midnights in its own day", () => {
		const env = setup();
		env.setClock(midnight - 120_000);
		env.tracker.setReading(true);
		readAt(env, 6);
		env.setClock(midnight + 2 * 86_400_000 + 60_000);
		env.tracker.tick();
		const rows = env.persisted.map((p) => p.row);
		expect(rows.every((r) => r.endedAt < midnight)).toBe(true);
		expect(env.tracker._inspect().hasSession).toBe(false);
	});

	it("does not retract a sitting closed at midnight", () => {
		const env = setup();
		env.setClock(midnight - 60_000);
		env.tracker.setReading(true);
		readAt(env, 16);
		env.tracker.discard();
		const retracted = env.furthest.filter(([, word]) => word === null).map(([id]) => id);
		expect(retracted).not.toContain("id1");
	});

	it("closes a sitting paused over midnight without warning about the noise floor", () => {
		const warn = vi.spyOn(log, "warn");
		const env = setup();
		env.setClock(midnight - 120_000);
		env.tracker.setReading(true);
		readAt(env, 6);
		env.tracker.setForeground(false);
		env.setClock(midnight + 60_000);
		env.tracker.finalize();
		expect(warn).not.toHaveBeenCalled();
		expect(env.persisted.filter((p) => p.row.id === "id1").at(-1)!.row.endedAt).toBeLessThan(
			midnight,
		);
	});

	it("deletes the written row of a discarded sitting, and only that", () => {
		const env = setup();
		env.tracker.setReading(true);
		readAt(env, 2);
		env.tracker.discard();
		expect(env.removed).toEqual([]);

		env.tracker.setReading(false);
		env.tracker.setReading(true);
		readAt(env, 4);
		env.tracker.setForeground(false);
		env.tracker.discard();
		expect(env.removed).toEqual(["id2"]);
	});

	it("handles the clock or zone moving back a day without a day-long sitting", () => {
		const env = setup();
		env.setClock(midnight + 30 * 60_000);
		env.tracker.setReading(true);
		readAt(env, 12);
		// Flying west: 00:31 becomes 23:31 the evening before.
		env.setClock(midnight - 29 * 60_000);
		readAt(env, 4);
		env.tracker.finalize();
		const [first, second] = env.persisted.filter((p) => p.kind === "flush").map((p) => p.row);
		expect(first!.durationMs).toBe(60_000);
		expect(second!.startedAt).toBe(midnight - 29 * 60_000 + POLL_MS);
		expect(second!.durationMs).toBeLessThan(60_000);
	});

	it("ends a sitting read straight through midnight at midnight, matching its duration", () => {
		const env = setup();
		env.setClock(midnight - 60_000);
		env.tracker.setReading(true);
		readAt(env, 16);
		const [before] = env.persisted.filter((p) => p.kind === "flush").map((p) => p.row);
		expect(before!.endedAt).toBe(midnight - 1);
		expect(before!.durationMs).toBeLessThanOrEqual(before!.endedAt - before!.startedAt + 1);
	});

	it("records no furthest word once everything read was rewound as browsing", () => {
		const env = setup({ initialPos: 100 });
		env.tracker.setReading(true);
		readAt(env, 4);
		env.tracker.setForeground(false);
		env.tracker.rewindTo(100);
		expect(env.persisted.at(-1)!.row.furthestWord).toBeNull();
	});
});

describe("SessionTracker when its row is deleted elsewhere", () => {
	/** Reads 20 words per poll for `ms`, so heartbeats fire along the way. */
	function read(env: ReturnType<typeof setup>, ms: number) {
		for (let elapsed = 0; elapsed < ms; elapsed += POLL_MS) {
			env.advance(POLL_MS);
			env.movePosition(20);
			env.tracker.tick();
		}
	}

	it("goes on under a new id holding only the reading after the deletion", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, HEARTBEAT_MS * 2);
		const deletedId = env.persisted.at(-1)!.row.id;
		const deletedAt = env.clock;
		const position = env.persisted.at(-1)!.row.endWord;

		env.tracker.forgetDeleted(new Set([deletedId]));
		read(env, HEARTBEAT_MS * 2);
		env.tracker.finalize();

		const after = env.persisted.filter((p) => p.row.id !== deletedId);
		expect(after.length).toBeGreaterThan(0);
		const last = after.at(-1)!.row;
		expect(last.id).not.toBe(deletedId);
		expect(last.startedAt).toBe(deletedAt);
		expect(last.durationMs).toBe(HEARTBEAT_MS * 2);
		expect(last.startWord).toBeGreaterThanOrEqual(position);
		expect(last.wordsRead).toBeLessThanOrEqual(20 * ((HEARTBEAT_MS * 2) / POLL_MS));
		// Nothing written under the deleted id once it was reported.
		const written = env.persisted.map((p) => p.row.id);
		expect(written.lastIndexOf(deletedId)).toBeLessThan(written.indexOf(last.id));
	});

	it("retracts the deleted sitting's furthest word, as a discard does", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, HEARTBEAT_MS);
		const id = env.tracker._inspect().sessionId!;
		env.tracker.forgetDeleted(new Set([id]));
		expect(env.furthest.at(-1)).toEqual([id, null]);
	});

	it("ignores deletions of other sessions", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, HEARTBEAT_MS);
		const before = env.tracker._inspect().sessionId;
		env.tracker.forgetDeleted(new Set(["someone-else"]));
		expect(env.tracker._inspect().sessionId).toBe(before);
	});

	it("keeps a paused sitting paused under its new id", () => {
		const env = setup();
		env.tracker.setReading(true);
		read(env, HEARTBEAT_MS);
		env.tracker.setForeground(false);
		const id = env.tracker._inspect().sessionId!;
		env.tracker.forgetDeleted(new Set([id]));
		const state = env.tracker._inspect();
		expect(state.sessionId).not.toBe(id);
		expect(state.activeSinceMs).toBeNull();
		expect(state.accumulatedActiveMs).toBe(0);
	});
});

describe("SessionTracker live rate", () => {
	function readFor(env: ReturnType<typeof setup>, ms: number, wordsPerPoll: number) {
		for (let t = 0; t < ms; t += POLL_MS) {
			env.advance(POLL_MS);
			env.movePosition(wordsPerPoll);
			env.tracker.tick();
		}
	}

	it("is null without a sitting", () => {
		expect(setup().tracker.getLiveRate()).toBeNull();
	});

	it("is null until the sitting has run long enough", () => {
		const env = setup();
		env.tracker.setReading(true);
		readFor(env, LIVE_RATE_MIN_ACTIVE_MS - POLL_MS, 20);
		expect(env.tracker.getLiveRate()).toBeNull();
		readFor(env, POLL_MS, 20);
		expect(env.tracker.getLiveRate()).toBe(240);
	});

	it("is null until enough words are read", () => {
		const env = setup();
		env.tracker.setReading(true);
		env.advance(LIVE_RATE_MIN_ACTIVE_MS * 2);
		env.movePosition(LIVE_RATE_MIN_WORDS - 1);
		env.tracker.markActivity();
		env.tracker.tick();
		expect(env.tracker.getLiveRate()).toBeNull();
	});

	it("matches the wpm the sitting's row records", () => {
		const env = setup();
		env.tracker.setReading(true);
		readFor(env, 95_000, 17);
		env.advance(2_500);
		const live = env.tracker.getLiveRate();
		env.tracker.finalize();
		expect(live).not.toBeNull();
		expect(live).toBe(env.persisted.at(-1)!.row.wpmAvg);
	});

	it("stops counting while the sitting is paused", () => {
		const env = setup();
		env.tracker.setReading(true);
		readFor(env, 60_000, 20);
		const before = env.tracker.getLiveRate();
		env.tracker.setForeground(false);
		env.advance(10 * 60_000 - 1);
		expect(env.tracker.getLiveRate()).toBe(before);
	});
});
