import {
	isMeasurableSitting,
	PROFILE_STAT_KEYS,
	type ProfileStatKey,
	type ReachedMilestone,
	rsvpTimeSavedMs,
	type SpeedModel,
	wpmFrom,
} from "@lesefluss/core";
import {
	formatDuration,
	formatMonth,
	formatWeekdayTime,
	shownDurationMs,
} from "../../utils/date-utils";
import { formatCompactCount } from "../../utils/format-number";
import { formatPercent } from "../../utils/format-percent";
import { hasWords, pageCountOf } from "../page-books";
import type { SessionRow } from "../reading-sessions/rules";
import { readingDaysOfSitting } from "../stats/aggregate";
import { milestoneFace } from "../stats/milestones";
import type { SummaryStats } from "../stats/session-summary";
import { timeSavedMs } from "../stats/speed-tab";
import type { ShareCardData, ShareCardTile } from "./render";

type CardBook = { title: string; author: string | null; coverImage: string | null };

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "±0");

const monthYear = (at: number) => formatMonth(at, { month: "short", year: "numeric" });

/** The card for one sitting, from the numbers the session summary already shows. */
export function sessionCardData(input: {
	book: CardBook;
	stats: SummaryStats;
	startedAt: number;
	milestones?: readonly ReachedMilestone[];
}): ShareCardData {
	const { book, stats } = input;
	const tiles: ShareCardTile[] = [];
	if (stats.wpm !== null) {
		tiles.push({
			label: stats.isRsvp ? "RSVP wpm" : "wpm",
			value: String(stats.wpm),
			delta: stats.deltaWpm ? signed(stats.deltaWpm) : undefined,
			rsvp: stats.isRsvp,
		});
	}
	tiles.push(
		stats.pages !== null
			? { label: "Pages", value: formatCompactCount(stats.pages.turned) }
			: { label: "Words", value: formatCompactCount(stats.words) },
	);
	if (stats.fromPercent !== null && stats.toPercent !== null) {
		const gained = Math.round((stats.toPercent - stats.fromPercent) * 10) / 10;
		tiles.push({ label: "Book", value: `+${formatPercent(gained, 1)}` });
	}
	if (stats.rsvp) {
		tiles.push({
			label: "Saved by RSVP",
			value: formatDuration(stats.rsvp.savedMs),
			hot: true,
			wide: true,
		});
	}
	const reached = input.milestones?.[0];
	if (reached) {
		const face = milestoneFace(reached.kind, reached.threshold);
		tiles.push({ label: face.caption, value: face.value, wide: true, rsvp: face.rsvp });
	}
	return {
		kind: "book",
		kicker: `Session · ${formatWeekdayTime(input.startedAt)}`,
		title: book.title,
		author: book.author,
		cover: book.coverImage,
		hero: formatDuration(stats.activeMs),
		progress:
			stats.fromPercent !== null && stats.toPercent !== null
				? { from: stats.fromPercent, to: stats.toPercent }
				: undefined,
		tiles,
		handle: null,
	};
}

/** The card for a finished book, over every sitting on it. */
export function finishedCardData(input: {
	book: CardBook & { wordCount: number; finishedAt: number; positionUnit?: string | null };
	sessions: readonly Pick<SessionRow, "mode" | "startedAt" | "durationMs" | "wordsRead">[];
	model: SpeedModel | undefined;
}): ShareCardData {
	const { book, sessions, model } = input;
	let activeMs = 0;
	const reading = { words: 0, ms: 0 };
	const rsvp = { words: 0, ms: 0 };
	const days = new Set<string>();
	for (const s of sessions) {
		activeMs += shownDurationMs(s.durationMs);
		if (s.durationMs > 0) for (const day of readingDaysOfSitting(s.startedAt)) days.add(day);
		if (!isMeasurableSitting(s)) continue;
		const side = s.mode === "rsvp" ? rsvp : reading;
		side.words += s.wordsRead;
		side.ms += s.durationMs;
	}
	const readingWpm = wpmFrom(reading.words, reading.ms);
	const rsvpWpm = wpmFrom(rsvp.words, rsvp.ms);
	const time = { label: "Time", value: formatDuration(activeMs) };
	const dayTile = { label: "Days", value: String(days.size) };

	let tiles: ShareCardTile[];
	if (!hasWords(book)) {
		tiles = [time, dayTile, { label: "Pages", value: String(pageCountOf(book)) }];
	} else if (rsvpWpm !== null) {
		tiles = [
			time,
			{ label: "RSVP wpm", value: String(rsvpWpm), rsvp: true },
			{ label: "Reading wpm", value: readingWpm !== null ? String(readingWpm) : "–" },
			dayTile,
		];
		// Saved against the reader's own speed, so a book read only in RSVP still has a baseline.
		const baseline = model && model.reading.source !== "default" ? model.reading.wpm : readingWpm;
		const savedMs = baseline ? rsvpTimeSavedMs(rsvp.words, baseline, rsvpWpm) : 0;
		if (savedMs >= 60_000) {
			tiles.push({ label: "Saved by RSVP", value: formatDuration(savedMs), hot: true, wide: true });
		}
	} else {
		tiles = [
			time,
			{ label: "wpm", value: readingWpm !== null ? String(readingWpm) : "–" },
			dayTile,
			{ label: "Words", value: formatCompactCount(book.wordCount) },
		];
	}
	return {
		kind: "book",
		kicker: `Finished · ${monthYear(book.finishedAt)}`,
		title: book.title,
		author: book.author,
		cover: book.coverImage,
		tiles,
		handle: null,
	};
}

/** The Speed tab's card: this year's speed over a wall of the books behind it. */
export function speedCardData(input: {
	model: SpeedModel;
	trend: readonly number[];
	trendDeltaWpm: number | null;
	year: { minutes: number; words: number; booksFinished: number };
	covers: readonly string[];
	now: number;
}): ShareCardData {
	const { model, year } = input;
	const yearLabel = new Date(input.now).getFullYear();
	const savedMs = model.rsvp && model.modesUsed.reading ? timeSavedMs(model) : 0;
	// A tile that would read 0 says nothing worth sharing, so it is left out.
	const tiles: ShareCardTile[] = [
		...(year.minutes > 0 ? [{ label: "Read", value: formatDuration(year.minutes * 60_000) }] : []),
		...(year.booksFinished > 0 ? [{ label: "Books", value: String(year.booksFinished) }] : []),
		...(savedMs >= 60_000
			? [{ label: "Saved", value: formatDuration(savedMs), hot: true }]
			: year.words > 0
				? [{ label: "Words", value: formatCompactCount(year.words) }]
				: []),
	];
	let heroes: ShareCardTile[];
	if (model.rsvp && model.modesUsed.reading) {
		heroes = [
			{ label: "Reading wpm", value: String(model.reading.wpm) },
			{ label: "RSVP wpm", value: String(model.rsvp.wpm), hot: true, rsvp: true },
		];
	} else {
		const isRsvp = model.rsvp !== null && !model.modesUsed.reading;
		heroes = [
			{
				label: isRsvp ? "RSVP wpm" : "wpm",
				value: String(isRsvp ? (model.rsvp?.wpm ?? 0) : model.reading.wpm),
				delta: input.trendDeltaWpm ? signed(input.trendDeltaWpm) : undefined,
				rsvp: isRsvp,
			},
		];
	}
	return {
		kind: "speed",
		kicker: `Reading speed · ${yearLabel}`,
		covers: [...input.covers],
		heroes,
		trend: [...input.trend],
		tiles,
		handle: null,
	};
}

export type StatsCardInput = {
	stats: readonly ProfileStatKey[];
	totals: { minutes: number; words: number; booksFinished: number };
	/** The measured reading speed, null until measured. */
	readingWpm: number | null;
	currentStreakDays: number;
	titles: readonly string[];
	kicker: string;
};

/** Whether the period has any reading to put on a card. */
export function hasPeriodActivity(totals: StatsCardInput["totals"]): boolean {
	return totals.minutes > 0 || totals.words > 0 || totals.booksFinished > 0;
}

/**
 * The stats card for one period: the first chosen stat with a value is the hero,
 * the rest are tiles. A stat with nothing to show is left out rather than drawn
 * as zero; null when none is left.
 */
export function statsCardData(input: StatsCardInput): ShareCardData | null {
	const { totals } = input;
	// The hero's caption has the card's width; a tile's label gets a quarter of it, so tiles take the short name.
	const values: Record<ProfileStatKey, { hero: ShareCardTile; tile: ShareCardTile } | null> = {
		booksFinished:
			totals.booksFinished > 0
				? {
						hero: {
							label: totals.booksFinished === 1 ? "Book finished" : "Books finished",
							value: String(totals.booksFinished),
						},
						tile: {
							label: totals.booksFinished === 1 ? "Book" : "Books",
							value: String(totals.booksFinished),
						},
					}
				: null,
		wordsRead:
			totals.words > 0
				? {
						hero: { label: "Words read", value: formatCompactCount(totals.words) },
						tile: { label: "Words", value: formatCompactCount(totals.words) },
					}
				: null,
		readingTime:
			totals.minutes > 0
				? {
						hero: { label: "Reading time", value: formatDuration(totals.minutes * 60_000) },
						tile: { label: "Time", value: formatDuration(totals.minutes * 60_000) },
					}
				: null,
		readingSpeed:
			input.readingWpm !== null
				? {
						hero: { label: "Reading speed · wpm", value: String(input.readingWpm) },
						tile: { label: "Speed", value: `${input.readingWpm} wpm` },
					}
				: null,
		currentStreak:
			input.currentStreakDays > 0
				? {
						hero: { label: "Day streak", value: String(input.currentStreakDays) },
						tile: {
							label: "Streak",
							value: `${input.currentStreakDays} ${input.currentStreakDays === 1 ? "day" : "days"}`,
						},
					}
				: null,
	};
	const shown = PROFILE_STAT_KEYS.filter((k) => input.stats.includes(k)).flatMap((k) => {
		const value = values[k];
		return value ? [value] : [];
	});
	if (!hasPeriodActivity(totals) || shown.length === 0) return null;
	const [hero, ...rest] = shown;
	return {
		kind: "stats",
		kicker: input.kicker,
		hero: hero.hero,
		tiles: rest.map((v) => v.tile),
		titles: [...input.titles],
	};
}
