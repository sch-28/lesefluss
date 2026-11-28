import { computeSpeedModel, wordPos } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { SessionRow } from "../../reading-sessions/rules";
import { summarize, todayMinutes } from "../session-summary";

const MIN = 60_000;
const NOW = 1_800_000_000_000;

function row(overrides: Partial<SessionRow> = {}): SessionRow {
	return {
		id: "s1",
		bookId: "b1",
		mode: "scroll",
		startedAt: NOW - 60 * MIN,
		endedAt: NOW - 30 * MIN,
		durationMs: 30 * MIN,
		wordsRead: 30 * 260,
		startWord: wordPos(4000),
		endWord: wordPos(4000 + 30 * 260),
		furthestWord: wordPos(4000 + 30 * 260),
		wpmAvg: 260,
		updatedAt: NOW,
		fontSize: null,
		segmentWpm: null,
		...overrides,
	};
}

const history = computeSpeedModel(
	[
		{
			bookId: "b0",
			mode: "scroll",
			startedAt: NOW - 86_400_000,
			durationMs: 60 * MIN,
			wordsRead: 60 * 250,
			wpmAvg: 250,
		},
		{
			bookId: "b0",
			mode: "rsvp",
			startedAt: NOW - 86_400_000,
			durationMs: 60 * MIN,
			wordsRead: 60 * 400,
			wpmAvg: 450,
		},
	],
	{ now: NOW, window: "all" },
);

describe("summarize a page book (LESE-280)", () => {
	const page = (over: Partial<SessionRow>) =>
		row({
			mode: "page",
			wordsRead: 0,
			wpmAvg: null,
			segmentWpm: null,
			furthestWord: null,
			...over,
		});

	it("counts the time and the pages turned forward, never words or a speed", () => {
		const stats = summarize(
			[
				page({
					id: "a",
					durationMs: 12 * MIN,
					startWord: wordPos(4000),
					endWord: wordPos(11_000),
					furthestWord: wordPos(11_000),
				}),
				page({
					id: "b",
					durationMs: 6 * MIN,
					startWord: wordPos(10_000),
					endWord: wordPos(13_500),
					furthestWord: wordPos(13_000),
				}),
			],
			200_000,
			history,
			13_000,
			200,
		);
		expect(stats).toMatchObject({
			activeMs: 18 * MIN,
			pages: { turned: 10, pageIndex: 13, of: 200 },
			words: 0,
			wpm: null,
			deltaWpm: null,
			rsvp: null,
			fromPercent: null,
			toPercent: null,
		});
	});

	it("counts no page for a sitting on one page, and nothing past the last page", () => {
		expect(
			summarize(
				[page({ startWord: wordPos(7200), endWord: wordPos(7900) })],
				200_000,
				history,
				null,
				200,
			).pages?.turned,
		).toBe(0);
		expect(
			summarize(
				[page({ startWord: wordPos(198_000), endWord: wordPos(250_000) })],
				200_000,
				history,
				null,
				200,
			).pages?.turned,
		).toBe(1);
	});

	it("counts a text PDF read as Pages in its own pages, from its words (LESE-300)", () => {
		// 30 pages of 250 words each: word 1000 is on page 5, word 3600 on page 15.
		const pageOf = (word: number) => Math.min(29, Math.floor(word / 250));
		const stats = summarize(
			[page({ startWord: wordPos(1000), endWord: wordPos(3600), furthestWord: wordPos(3600) })],
			7500,
			history,
			3600,
			30,
			pageOf,
		);
		expect(stats).toMatchObject({
			pages: { turned: 10, pageIndex: 14, of: 30 },
			words: 0,
			wpm: null,
			fromPercent: null,
		});
	});

	it("a book of words has no pages", () => {
		expect(summarize([row()], 100_000, history).pages).toBeNull();
	});
});

describe("summarize", () => {
	it("compares a reading sitting with the reading average", () => {
		const stats = summarize([row()], 100_000, history);
		expect(stats).toMatchObject({
			isRsvp: false,
			activeMs: 30 * MIN,
			words: 7800,
			wpm: 260,
			deltaWpm: 10,
			fromPercent: 4,
			rsvp: null,
		});
		expect(stats.toPercent).toBeCloseTo(11.8);
	});

	it("shows RSVP's own speed and the time it saved", () => {
		const stats = summarize(
			[row({ mode: "rsvp", wordsRead: 30 * 500, wpmAvg: 500 })],
			100_000,
			history,
		);
		expect(stats.isRsvp).toBe(true);
		expect(stats.wpm).toBe(500);
		expect(stats.deltaWpm).toBe(100);
		// 15000 words: 60 min at 250 wpm, 30 at 500.
		expect(stats.rsvp).toMatchObject({ savedMs: 30 * MIN, rsvpMs: 30 * MIN, baselineMs: 60 * MIN });
	});

	it("names the mode read longest in a mixed visit and spans the book from first to last", () => {
		const stats = summarize(
			[
				row({
					durationMs: 10 * MIN,
					wordsRead: 2500,
					startWord: wordPos(1000),
					endWord: wordPos(3500),
				}),
				row({
					id: "s2",
					mode: "rsvp",
					durationMs: 20 * MIN,
					wordsRead: 8000,
					startWord: wordPos(3500),
					endWord: wordPos(11_500),
				}),
			],
			100_000,
			history,
		);
		expect(stats.isRsvp).toBe(true);
		expect(stats.wpm).toBe(400);
		expect(stats.words).toBe(10_500);
		expect([stats.fromPercent, stats.toPercent]).toEqual([1, 11.5]);
	});

	it("ends at the saved position after a jump the reader stayed at, counting only the words read (LESE-238)", () => {
		const read = row({ wordsRead: 300, startWord: wordPos(0), endWord: wordPos(300) });
		const stats = summarize([read], 100_000, history, 45_000);
		expect([stats.fromPercent, stats.toPercent]).toEqual([44.7, 45]);
	});

	it("starts no earlier than the first sitting when words were read twice", () => {
		const reread = row({ wordsRead: 2000, startWord: wordPos(41_000), endWord: wordPos(42_000) });
		const stats = summarize([reread], 100_000, history, 42_000);
		expect([stats.fromPercent, stats.toPercent]).toEqual([41, 42]);
	});

	it("spans the words read up to the saved position when the sittings straddle a jump", () => {
		const before = row({ wordsRead: 300, startWord: wordPos(0), endWord: wordPos(300) });
		const after = row({ wordsRead: 300, startWord: wordPos(45_000), endWord: wordPos(45_300) });
		const stats = summarize([before, after], 100_000, history, 45_300);
		expect(stats.fromPercent).toBeCloseTo(44.7);
		expect(stats.toPercent).toBeCloseTo(45.3);
	});

	it("sits at the saved position after a jump back the reader stayed at", () => {
		const read = row({ wordsRead: 300, startWord: wordPos(41_000), endWord: wordPos(41_300) });
		const stats = summarize([read], 100_000, history, 10_000);
		expect([stats.fromPercent, stats.toPercent]).toEqual([10, 10]);
	});

	it("spans the sittings when the saved position is unknown", () => {
		const read = row({ wordsRead: 300, startWord: wordPos(41_000), endWord: wordPos(41_300) });
		const stats = summarize([read], 100_000, history, null);
		expect([stats.fromPercent, stats.toPercent]).toEqual([41, 41.3]);
	});

	it("leaves out what it cannot know", () => {
		const stats = summarize([row({ mode: "rsvp", wordsRead: 30 * 500 })], 0, undefined);
		expect(stats).toMatchObject({ deltaWpm: null, fromPercent: null, toPercent: null, rsvp: null });
	});
});

describe("todayMinutes", () => {
	it("counts whole minutes down, as Sessions shows them", () => {
		expect(todayMinutes(106_000, 106_000)).toEqual({ earlier: 0, total: 1 });
	});

	it("splits today into earlier reading and this sitting", () => {
		expect(todayMinutes(52 * MIN, 34 * MIN)).toEqual({ earlier: 18, total: 52 });
	});

	it("counts the sitting before its write reaches today's totals", () => {
		expect(todayMinutes(10 * MIN, 34 * MIN)).toEqual({ earlier: 0, total: 34 });
	});
});
