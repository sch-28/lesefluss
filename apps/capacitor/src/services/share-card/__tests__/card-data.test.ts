import { computeSpeedModel } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { finishedCardData, speedCardData, statsCardData } from "../card-data";

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = new Date(2026, 10, 1, 20).getTime();
const book = {
	title: "Morning Star",
	author: "Pierce Brown",
	coverImage: null,
	wordCount: 176_000,
	finishedAt: new Date(2026, 10, 18, 22).getTime(),
};

const sitting = (day: number, mode: "scroll" | "rsvp", minutes: number, wpm: number) => ({
	mode,
	startedAt: T0 + day * DAY,
	durationMs: minutes * MIN,
	wordsRead: minutes * wpm,
});

describe("finishedCardData", () => {
	it("a reader's finished book: time, wpm, days and words", () => {
		const card = finishedCardData({
			book,
			sessions: [
				sitting(0, "scroll", 60, 250),
				sitting(0, "scroll", 30, 250),
				sitting(2, "scroll", 90, 250),
			],
			model: undefined,
		});
		expect(card.kind).toBe("book");
		if (card.kind !== "book") return;
		expect(card.kicker).toBe("Finished · Nov 2026");
		expect(card.tiles.map((t) => [t.label, t.value])).toEqual([
			["Time", "3h"],
			["wpm", "250"],
			["Days", "2"],
			["Words", "176k"],
		]);
	});

	it("an RSVP book: both speeds and the time RSVP saved against the reader's own speed", () => {
		const now = T0;
		const model = computeSpeedModel([sitting(-5, "scroll", 120, 200)], { now });
		const card = finishedCardData({
			book,
			sessions: [sitting(0, "rsvp", 60, 400), sitting(1, "scroll", 30, 220)],
			model,
		});
		if (card.kind !== "book") throw new Error("book card expected");
		expect(card.tiles.map((t) => [t.label, t.value])).toEqual([
			["Time", "1h 30m"],
			["RSVP wpm", "400"],
			["Reading wpm", "220"],
			["Days", "2"],
			// 24,000 RSVP words at 200 wpm take 2h, at 400 wpm 1h.
			["Saved by RSVP", "1h"],
		]);
		expect(card.tiles.at(-1)).toMatchObject({ hot: true, wide: true });
	});
});

describe("speedCardData", () => {
	const model = computeSpeedModel([sitting(-5, "scroll", 120, 200)], { now: T0 });

	it("leaves out a tile that would read 0", () => {
		const card = speedCardData({
			model,
			trend: [],
			trendDeltaWpm: null,
			year: { minutes: 120, words: 24_000, booksFinished: 0 },
			covers: [],
			now: T0,
		});
		if (card.kind !== "speed") throw new Error("speed card expected");
		expect(card.tiles.map((t) => t.label)).toEqual(["Read", "Words"]);
		expect(card.tiles.some((t) => t.value === "0")).toBe(false);
	});
});

describe("statsCardData", () => {
	const base = {
		stats: ["booksFinished", "wordsRead", "readingTime"] as const,
		totals: { minutes: 125, words: 31_000, booksFinished: 2 },
		readingWpm: 280,
		currentStreakDays: 4,
		titles: [] as string[],
		kicker: "Reading · 2026",
	};

	it("leads with the first chosen stat and keeps the chosen order", () => {
		const card = statsCardData({ ...base, stats: ["readingTime", "booksFinished"] });
		if (card?.kind !== "stats") throw new Error("expected a stats card");
		expect(card.hero?.label).toBe("Books finished");
		expect(card.tiles.map((t) => t.label)).toEqual(["Reading time"]);
		expect(card.titles).toEqual([]);
	});

	it("leaves out a stat with nothing to show instead of drawing zero", () => {
		const card = statsCardData({
			...base,
			stats: ["booksFinished", "wordsRead", "readingSpeed", "currentStreak"],
			totals: { ...base.totals, booksFinished: 0 },
			readingWpm: null,
			currentStreakDays: 0,
		});
		if (card?.kind !== "stats") throw new Error("expected a stats card");
		expect(card.hero?.label).toBe("Words read");
		expect(card.tiles).toEqual([]);
	});

	it("labels speed as reading speed and carries titles only when given", () => {
		const card = statsCardData({
			...base,
			stats: ["readingSpeed"],
			titles: ["Morning Star", "The Serial"],
		});
		if (card?.kind !== "stats") throw new Error("expected a stats card");
		expect(card.hero).toEqual({ label: "Reading speed · wpm", value: "280" });
		expect(card.titles).toEqual(["Morning Star", "The Serial"]);
	});

	it("is null for a period without reading, or when no chosen stat has a value", () => {
		expect(
			statsCardData({ ...base, totals: { minutes: 0, words: 0, booksFinished: 0 } }),
		).toBeNull();
		expect(statsCardData({ ...base, stats: [] })).toBeNull();
		expect(statsCardData({ ...base, stats: ["readingSpeed"], readingWpm: null })).toBeNull();
	});
});
