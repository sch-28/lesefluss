// @vitest-environment node
/**
 * Query-level tests for the stats surface, against real SQLite.
 *
 * The load-bearing claim these exist for: the plausibility ceiling discards a
 * sitting's *rate* and nothing else. Time read and words read are what the
 * reader actually spent and covered, so a position jump must still count toward
 * both. That guarantee lives here, in the query layer, and was previously only
 * pinned indirectly through the pure aggregation module.
 */
import type { SQLInputValue } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDuration, shownDurationMs } from "../../../utils/date-utils";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const {
	getBookStats,
	getCurrentlyReading,
	getDailyReading,
	getFinishedBooks,
	getFinishedTitles,
	getHourHistogram,
	getMilestones,
	getPeriodTotals,
	getReadingRecords,
	getSpeedTab,
	getStreak,
	getTopBooks,
} = await import("../queries/stats");

const BOOK_ID = "b1";
const MINUTE = 60_000;

function insertBook(overrides: Partial<Record<string, unknown>> = {}) {
	const row = {
		id: BOOK_ID,
		title: "A Book",
		author: "Someone",
		file_format: "epub",
		size: 1,
		word_position: 0,
		word_count: 100_000,
		is_active: 0,
		added_at: 0,
		deleted: 0,
		series_id: null,
		first_sitting_at: 1,
		...overrides,
	};
	const keys = Object.keys(row);
	raw
		.prepare(`INSERT INTO books (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`)
		.run(...(Object.values(row) as SQLInputValue[]));
}

function insertSeries(id: string, title: string) {
	raw
		.prepare(
			`INSERT INTO series (id, title, source_url, toc_url, provider, created_at, updated_at, deleted)
			 VALUES (?,?,?,?,?,?,?,?)`,
		)
		.run(id, title, "https://example.test", "https://example.test/toc", "royalroad", 0, 0, 0);
}

let sessionSeq = 0;
function insertSession(opts: {
	startedAt: number;
	durationMs: number;
	wordsRead: number;
	mode?: string;
	bookId?: string;
}) {
	sessionSeq += 1;
	raw
		.prepare(
			`INSERT INTO reading_sessions
			 (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, wpm_avg, updated_at)
			 VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		)
		.run(
			`s${sessionSeq}`,
			opts.bookId ?? BOOK_ID,
			opts.mode ?? "scroll",
			opts.startedAt,
			opts.startedAt + opts.durationMs,
			opts.durationMs,
			opts.wordsRead,
			0,
			opts.wordsRead,
			null,
			opts.startedAt,
		);
}

/** 10 minutes, 3000 words: an ordinary 300 wpm sitting. */
const HONEST = { durationMs: 10 * MINUTE, wordsRead: 3000 };
/** 22488 words in about a minute: a position jump, from the real device DB (stretched past the 1-min bar). */
const JUMP = { durationMs: 70_000, wordsRead: 22_488 };

beforeEach(() => {
	raw.exec("DELETE FROM reading_sessions");
	raw.exec("DELETE FROM books");
	raw.exec("DELETE FROM series");
	sessionSeq = 0;
});

describe("getBookStats", () => {
	it("counts a position jump toward time, but not toward speed", async () => {
		insertBook();
		insertSession({ startedAt: 1000, ...HONEST });
		insertSession({ startedAt: 2000, ...JUMP });

		const s = await getBookStats(BOOK_ID);
		// Totals are what the reader spent and covered: both sittings count.
		expect(s.totalDurationMs).toBe(HONEST.durationMs + shownDurationMs(JUMP.durationMs));
		expect(s.sessionCount).toBe(2);
		// The rate is only the honest sitting. Including the jump would give
		// roughly 2400 wpm.
		expect(s.measuredWpm).toBe(300);
	});

	it("reports the first and last sitting, not the row order", async () => {
		insertBook();
		// Inserted newest-first so a query that trusted insertion order would fail.
		insertSession({ startedAt: 9000, ...HONEST });
		insertSession({ startedAt: 1000, ...HONEST });

		const s = await getBookStats(BOOK_ID);
		expect(s.firstReadAt).toBe(1000);
		expect(s.lastReadAt).toBe(9000);
	});

	it("leaves out sittings under a minute, as the book's session list does", async () => {
		insertBook();
		insertSession({ startedAt: 1000, ...HONEST });
		insertSession({ startedAt: 2000, durationMs: 30_000, wordsRead: 150 });

		const s = await getBookStats(BOOK_ID);
		expect(s.totalDurationMs).toBe(HONEST.durationMs);
		expect(s.sessionCount).toBe(1);
	});

	it("has no first sitting when the book was never read", async () => {
		insertBook();
		const s = await getBookStats(BOOK_ID);
		expect(s.firstReadAt).toBeNull();
		expect(s.sessionCount).toBe(0);
	});

	it("leaves the speed unmeasured when every sitting is implausible", async () => {
		insertBook();
		insertSession({ startedAt: 1000, ...JUMP });

		const s = await getBookStats(BOOK_ID);
		expect(s.totalDurationMs).toBe(shownDurationMs(JUMP.durationMs));
		expect(s.sessionCount).toBe(1);
		expect(s.measuredWpm).toBeNull();
		expect(s.speedSeries).toEqual([]);
	});
});

describe("getPeriodTotals", () => {
	it("counts every sitting's time and words, ceiling or not", async () => {
		insertBook();
		insertSession({ startedAt: 1000, ...HONEST });
		// 90 seconds, so the literal below distinguishes rounding from truncation.
		insertSession({ startedAt: 2000, durationMs: 90_000, wordsRead: 22_488 });

		const totals = await getPeriodTotals(0, 10_000);
		expect(totals.words).toBe(HONEST.wordsRead + 22_488);
		// 10min + 1.5min, the 1.5 rounded up as its Stats › Sessions row shows it.
		expect(totals.minutes).toBe(12);
	});

	it("adds each sitting's whole minutes, the sum Stats › Sessions shows (AC-6)", async () => {
		insertBook();
		const sittings = [90_000, 90_000, 150_000];
		sittings.forEach((durationMs, i) => {
			insertSession({ startedAt: 1000 + i, durationMs, wordsRead: 100 });
		});

		const totals = await getPeriodTotals(0, 10_000);
		// 2 + 2 + 3 as listed; the sum of the raw times would floor to 5.
		expect(totals.minutes).toBe(7);
		const listed = sittings.reduce((ms, d) => ms + shownDurationMs(d), 0);
		expect(formatDuration(totals.minutes * MINUTE)).toBe(formatDuration(listed));
	});

	it("leaves out sittings under a minute, as Stats › Sessions does", async () => {
		insertBook();
		insertSession({ startedAt: 1000, ...HONEST });
		insertSession({ startedAt: 2000, durationMs: 59_000, wordsRead: 200 });

		const totals = await getPeriodTotals(0, 10_000);
		expect(totals.words).toBe(HONEST.wordsRead);
		expect(totals.minutes).toBe(10);
	});

	it("counts the same hours as the hours milestone", async () => {
		insertBook();
		// 300 sittings of 1m40s: 10h as each row shows it, 8h20m to the millisecond.
		for (let i = 0; i < 300; i++) {
			insertSession({ startedAt: 1000 + i, durationMs: 100_000, wordsRead: 100 });
		}
		const totals = await getPeriodTotals(0, 10_000);
		expect(totals.minutes).toBe(600);
		const milestones = await getMilestones();
		expect(milestones.reached.find((m) => m.kind === "hours")).toMatchObject({ threshold: 10 });
	});

	it("excludes sittings on either side of the window", async () => {
		insertBook();
		insertSession({ startedAt: 500, ...HONEST }); // before periodStart
		insertSession({ startedAt: 5000, ...HONEST }); // inside
		insertSession({ startedAt: 20_000, ...HONEST }); // after periodEnd

		const totals = await getPeriodTotals(1000, 10_000);
		expect(totals.words).toBe(HONEST.wordsRead);
	});
});

describe("getBookStats longest sitting", () => {
	it("reports the longest sitting and when it happened", async () => {
		insertBook();
		insertSession({ startedAt: 1000, durationMs: 5 * MINUTE, wordsRead: 1500 });
		insertSession({ startedAt: 2000, durationMs: 20 * MINUTE, wordsRead: 6000 });
		insertSession({ startedAt: 3000, durationMs: 9 * MINUTE, wordsRead: 2700 });

		const s = await getBookStats(BOOK_ID);
		expect(s.longestSessionMs).toBe(20 * MINUTE);
		expect(s.longestSessionAt).toBe(2000);
	});

	it("has no longest sitting when the book was never read", async () => {
		insertBook();
		const s = await getBookStats(BOOK_ID);
		expect(s.longestSessionMs).toBe(0);
		expect(s.longestSessionAt).toBeNull();
	});
});

describe("getCurrentlyReading", () => {
	it("lists started, unfinished books newest first", async () => {
		insertBook({ id: "a", word_position: 500, last_read: 1000 });
		insertBook({ id: "b", word_position: 900, last_read: 5000 });
		const shelf = await getCurrentlyReading();
		expect(shelf.map((book) => book.id)).toEqual(["b", "a"]);
		expect(shelf[0]?.href).toBe("/tabs/library/book/b");
	});

	it("excludes unopened books, finished books and serial chapters", async () => {
		insertBook({ id: "unopened", word_position: 0 });
		insertBook({ id: "done", word_position: 900, finished_at: 4000 });
		insertBook({ id: "chapter", word_position: 900, series_id: "s1" });
		insertBook({ id: "reading", word_position: 900 });

		expect((await getCurrentlyReading()).map((book) => book.id)).toEqual(["reading"]);
	});

	// One definition of "reading": the shelf status, not "has any position".
	it("lists the Reading shelf: no Want to read or Dropped book, a long book before 1%", async () => {
		insertBook({ id: "dropped", word_position: 900, status: "dropped", last_read: 4 });
		insertBook({ id: "want", word_position: 900, status: "want", last_read: 3 });
		insertBook({ id: "manual", word_position: 0, status: "reading", last_read: 2 });
		insertBook({ id: "long", word_position: 200, word_count: 1_200_000, last_read: 1 });

		expect((await getCurrentlyReading()).map((book) => book.id)).toEqual(["manual", "long"]);
	});

	it("keeps a page book on the shelf until its last page, past 95 %", async () => {
		insertBook({ id: "comic", position_unit: "page", word_count: 200_000, word_position: 194_500 });

		expect((await getCurrentlyReading()).map((book) => book.id)).toEqual(["comic"]);
	});

	it("never counts a page book as the longest book finished", async () => {
		insertBook({ id: "novel", title: "Novel", word_position: 99_000, finished_at: 1 });
		insertBook({
			id: "comic",
			title: "Comic",
			position_unit: "page",
			word_count: 2_000_000,
			word_position: 1_999_500,
			finished_at: 1,
		});

		expect((await getReadingRecords()).longestBookFinished).toEqual({
			words: 100_000,
			title: "Novel",
		});
	});

	it("lists a book with a saved place but no real sitting (LESE-335)", async () => {
		insertBook({ id: "glanced", word_position: 900, last_read: 2, first_sitting_at: null });
		insertBook({ id: "read", word_position: 900, last_read: 1 });
		insertBook({ id: "unopened", word_position: 0, last_read: 3, first_sitting_at: null });

		expect((await getCurrentlyReading()).map((book) => book.id)).toEqual(["glanced", "read"]);
	});

	it("reports progress as a clamped percentage", async () => {
		insertBook({ id: "a", word_position: 25_000, word_count: 100_000 });
		expect((await getCurrentlyReading())[0]?.percent).toBe(25);
	});
});

describe("getFinishedBooks", () => {
	it("lists finished books newest first", async () => {
		insertBook({ id: "old", finished_at: 1000 });
		insertBook({ id: "new", finished_at: 9000 });
		const { books: shelf } = await getFinishedBooks();
		expect(shelf.map((book) => book.id)).toEqual(["new", "old"]);
	});

	it("excludes unfinished books and serial chapters", async () => {
		insertBook({ id: "reading", word_position: 500 });
		insertBook({ id: "chapter", series_id: "s1", finished_at: 2000 });
		insertBook({ id: "done", finished_at: 3000 });
		const { books: shelf } = await getFinishedBooks();
		expect(shelf.map((book) => book.id)).toEqual(["done"]);
	});

	// The shelf is capped, so counting the returned rows would freeze the
	// subtitle at the cap once the reader passes it.
	it("counts every finished book, not just the page it returns", async () => {
		for (let i = 0; i < 25; i++) insertBook({ id: `b${i}`, finished_at: 1000 + i });
		const { books: shelf, total } = await getFinishedBooks();
		expect(shelf.length).toBe(20);
		expect(total).toBe(25);
	});
});

describe("getFinishedTitles", () => {
	it("lists works finished in the window newest first, chapters under their series title", async () => {
		insertSeries("s1", "The Serial");
		insertBook({ id: "before", title: "Before", finished_at: 500 });
		insertBook({ id: "a", title: "First", finished_at: 2000 });
		insertBook({ id: "c1", title: "Chapter 1", series_id: "s1", finished_at: 3000 });
		insertBook({ id: "c2", title: "Chapter 2", series_id: "s1", finished_at: 4000 });
		insertBook({ id: "b", title: "Second", finished_at: 5000 });
		insertBook({ id: "gone", title: "Deleted", finished_at: 6000, deleted: 1 });
		insertBook({ id: "after", title: "After", finished_at: 9000 });
		expect(await getFinishedTitles(1000, 9000)).toEqual(["Second", "The Serial", "First"]);
		expect(await getFinishedTitles(1000, 9000, 2)).toEqual(["Second", "The Serial"]);
	});
});

describe("getTopBooks", () => {
	it("reports overall progress, not what was read in the window", async () => {
		insertBook({ word_position: 40_000, word_count: 100_000 });
		insertSession({ startedAt: 5000, durationMs: MINUTE, wordsRead: 10 });

		const [top] = await getTopBooks({ since: 4000 });
		expect(top?.wordPosition).toBe(40_000);
		expect(top?.wordCount).toBe(100_000);
	});

	it("adds each sitting's minutes as Stats › Sessions lists them", async () => {
		insertBook();
		insertSession({ startedAt: 5000, durationMs: 100_000, wordsRead: 10 });
		insertSession({ startedAt: 6000, durationMs: 100_000, wordsRead: 10 });

		const [top] = await getTopBooks({ since: 4000 });
		expect(top?.durationMs).toBe(4 * MINUTE);
	});

	it("marks a page book, whose count is in pages", async () => {
		insertBook({ id: "scan", position_unit: "page", word_count: 200_000, word_position: 5_000 });
		insertBook({ id: "novel" });
		insertSession({ startedAt: 1000, bookId: "scan", ...HONEST });
		insertSession({ startedAt: 2000, bookId: "novel", ...HONEST });

		const works = await getTopBooks({ since: 0 });
		expect(Object.fromEntries(works.map((w) => [w.workId, w.positionUnit]))).toEqual({
			scan: "page",
			novel: "word",
		});
	});

	it("folds a serial's chapters into one entry summing their length", async () => {
		insertBook({ id: "c1", series_id: "s1", word_count: 30_000, word_position: 30_000 });
		insertBook({ id: "c2", series_id: "s1", word_count: 20_000, word_position: 5_000 });
		insertSeries("s1", "A Serial");
		insertSession({ startedAt: 1000, bookId: "c1", ...HONEST });
		insertSession({ startedAt: 2000, bookId: "c2", ...HONEST });

		const works = await getTopBooks({ since: 0 });
		expect(works).toHaveLength(1);
		expect(works[0]?.isSeries).toBe(true);
		expect(works[0]?.title).toBe("A Serial");
		expect(works[0]?.wordCount).toBe(50_000);
		expect(works[0]?.wordPosition).toBe(35_000);
		expect(works[0]?.durationMs).toBe(2 * HONEST.durationMs);
	});

	it("omits deleted books", async () => {
		insertBook({ deleted: 1 });
		insertSession({ startedAt: 1000, ...HONEST });

		expect(await getTopBooks({ since: 0 })).toEqual([]);
	});

	it("leaves out sittings under a minute, as Stats › Sessions does", async () => {
		insertBook();
		insertBook({ id: "glanced" });
		insertSession({ startedAt: 1000, ...HONEST });
		insertSession({ startedAt: 2000, durationMs: 30_000, wordsRead: 150 });
		insertSession({ startedAt: 3000, bookId: "glanced", durationMs: 30_000, wordsRead: 150 });

		const works = await getTopBooks({ since: 0 });
		expect(works.map((w) => w.workId)).toEqual([BOOK_ID]);
		expect(works[0]?.durationMs).toBe(HONEST.durationMs);
	});
});

describe("sittings under a minute", () => {
	const SHORT = { durationMs: 30_000, wordsRead: 150 };

	it("do not count toward the streak", async () => {
		// Midday, so the late-night rule cannot count the sitting toward yesterday too.
		const now = new Date(2026, 4, 10, 12).getTime();
		vi.useFakeTimers({ toFake: ["Date"], now });
		try {
			insertBook();
			insertSession({ startedAt: now - 5 * MINUTE, ...SHORT });
			expect((await getStreak()).current).toBe(0);

			insertSession({ startedAt: now - 20 * MINUTE, ...HONEST });
			expect((await getStreak()).current).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("do not show on the streak calendar", async () => {
		insertBook();
		const day = new Date(2026, 4, 10, 12).getTime();
		insertSession({ startedAt: day, ...HONEST });
		insertSession({ startedAt: day + 60 * MINUTE, ...SHORT });
		insertSession({ startedAt: day - 2 * 24 * 60 * MINUTE, ...SHORT });

		const { msByDay, readDays } = await getDailyReading();
		expect([...msByDay]).toEqual([["2026-05-10", HONEST.durationMs]]);
		expect(readDays).toEqual(new Set(["2026-05-10"]));
	});
	it("do not count toward milestones", async () => {
		insertBook();
		const day = new Date(2026, 4, 10, 12).getTime();
		insertSession({ startedAt: day, ...HONEST });
		insertSession({ startedAt: day + 60 * MINUTE, ...SHORT });
		insertSession({ startedAt: day - 24 * 60 * MINUTE, ...SHORT });

		const { next } = await getMilestones();
		expect(next.find((m) => m.kind === "words")?.current).toBe(HONEST.wordsRead);
		expect(next.find((m) => m.kind === "streak")?.current).toBe(1);
	});

	it("do not set the best day", async () => {
		insertBook();
		const day = new Date(2026, 4, 10, 12).getTime();
		insertSession({ startedAt: day, ...HONEST });
		insertSession({ startedAt: day + 60 * MINUTE, ...SHORT });

		const { bestDay } = await getReadingRecords();
		expect(bestDay?.durationMs).toBe(HONEST.durationMs);
	});

	it("still count toward the fastest book, so the Overview and the Speed tab agree", async () => {
		insertBook();
		const day = new Date(2026, 4, 10, 12).getTime();
		insertSession({ startedAt: day, ...HONEST });
		insertSession({ startedAt: day + 60 * MINUTE, durationMs: 30_000, wordsRead: 200 });

		const { fastestBook } = await getReadingRecords();
		expect(fastestBook).not.toBeNull();
		expect(fastestBook).toEqual((await getSpeedTab()).records.fastestBook);
	});

	it("do not show in the reading hours", async () => {
		insertBook();
		insertSession({ startedAt: new Date(2026, 4, 10, 9).getTime(), ...HONEST });
		insertSession({ startedAt: new Date(2026, 4, 10, 15).getTime(), ...SHORT });

		const hours = await getHourHistogram();
		expect(hours[9]).toBe(10);
		expect(hours[15]).toBe(0);
	});
});

describe("a page book's sittings (LESE-280)", () => {
	const PAGE_SITTING = { durationMs: 12 * MINUTE, wordsRead: 0, mode: "page", bookId: "comic" };

	it("share the time: minutes, the streak and the calendar count them", async () => {
		const now = new Date(2026, 4, 10, 12).getTime();
		vi.useFakeTimers({ toFake: ["Date"], now });
		try {
			insertBook();
			insertBook({ id: "comic", position_unit: "page", word_count: 200_000 });
			insertSession({ startedAt: now - 30 * MINUTE, ...PAGE_SITTING });
			expect((await getStreak()).current).toBe(1);
			const totals = await getPeriodTotals(now - 60 * MINUTE, now);
			expect(totals).toMatchObject({ minutes: 12, words: 0 });
			const { msByDay } = await getDailyReading();
			expect(msByDay.get("2026-05-10")).toBe(12 * MINUTE);
			const { next } = await getMilestones();
			expect(next.find((m) => m.kind === "words")?.current).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("never enter a speed or a word total", async () => {
		insertBook();
		insertBook({ id: "comic", position_unit: "page", word_count: 200_000 });
		insertSession({ startedAt: 1000, ...HONEST });
		const speed = await getSpeedTab();
		expect(speed.records.fastestSitting?.wpm).toBe(300);
		insertSession({ startedAt: 2000, ...PAGE_SITTING });
		const totals = await getPeriodTotals(0, 10_000);
		expect(totals).toMatchObject({ minutes: 22, words: HONEST.wordsRead });
		expect(await getSpeedTab()).toEqual(speed);
	});
});
