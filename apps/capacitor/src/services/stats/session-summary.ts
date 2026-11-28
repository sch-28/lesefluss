import {
	isMeasurableSitting,
	type MeasuredReadingMode,
	rsvpTimeSavedMs,
	type SpeedModel,
	wpmFrom,
} from "@lesefluss/core";
import { pageIndexAt } from "../page-books";
import type { SessionRow } from "../reading-sessions/rules";
import { modeAverage } from "./speed-tab";

export type SummaryStats = {
	isRsvp: boolean;
	activeMs: number;
	words: number;
	/** A page book's pages turned forward and the page it ends on; null for a book of words. */
	pages: { turned: number; pageIndex: number; of: number } | null;
	wpm: number | null;
	/** This sitting against the same mode's average; null without one to compare with. */
	deltaWpm: number | null;
	/** Positions in percent of the book; null when its length is unknown. */
	fromPercent: number | null;
	toPercent: number | null;
	rsvp: { savedMs: number; rsvpMs: number; baselineMs: number; baselineWpm: number } | null;
};

function dominantMode(sittings: SessionRow[]): MeasuredReadingMode | null {
	const byMode = new Map<MeasuredReadingMode, number>();
	for (const s of sittings) {
		if (s.mode === "listen") continue;
		byMode.set(s.mode, (byMode.get(s.mode) ?? 0) + s.durationMs);
	}
	let best: MeasuredReadingMode | null = null;
	for (const [mode, ms] of byMode) if (best === null || ms > (byMode.get(best) ?? 0)) best = mode;
	return best;
}

function speedOf(sittings: SessionRow[], isRsvp: boolean): { words: number; ms: number } {
	let words = 0;
	let ms = 0;
	for (const s of sittings) {
		if (!isMeasurableSitting(s) || (s.mode === "rsvp") !== isRsvp) continue;
		words += s.wordsRead;
		ms += s.durationMs;
	}
	return { words, ms };
}

function percentOf(word: number, wordCount: number): number | null {
	return wordCount > 0 ? Math.min(100, Math.max(0, (word / wordCount) * 100)) : null;
}

/** Each sitting's pages from its first to its furthest, so a page turned back and read again counts once per sitting. */
function pagesTurned(sittings: SessionRow[], pageOf: (position: number) => number): number {
	let pages = 0;
	for (const s of sittings) {
		const reached = Math.max(s.endWord, s.furthestWord ?? 0);
		pages += Math.max(0, pageOf(reached) - pageOf(s.startWord));
	}
	return pages;
}

/**
 * Sittings read in pages: their time and pages, never words, a speed or a percent
 * (LESE-262). A page book's positions are its pages; a text PDF read as Pages
 * brings `pageOf` for its words.
 */
function summarizePages(
	sittings: SessionRow[],
	pageCount: number,
	position: number | null,
	pageOf: (position: number) => number = (p) => pageIndexAt(p, pageCount),
): SummaryStats {
	const to = position ?? sittings[sittings.length - 1]?.endWord ?? 0;
	return {
		isRsvp: false,
		activeMs: sittings.reduce((sum, s) => sum + s.durationMs, 0),
		words: 0,
		pages: {
			turned: pagesTurned(sittings, pageOf),
			pageIndex: Math.min(pageOf(to), pageCount - 1),
			of: pageCount,
		},
		wpm: null,
		deltaWpm: null,
		fromPercent: null,
		toPercent: null,
		rsvp: null,
	};
}

/**
 * `sittings` sorted by start, as the summary store hands them over. `position` is the
 * book's saved word, which a jump the reader stayed at moves without any sitting
 * reading it: the summary's span then ends there and starts no further back than
 * the words read. With `pageCount` the book is read in pages: a page book, or with
 * `pageOf` a text PDF read as Pages.
 */
export function summarize(
	sittings: SessionRow[],
	wordCount: number,
	model: SpeedModel | undefined,
	position: number | null = null,
	pageCount: number | null = null,
	pageOf?: (position: number) => number,
): SummaryStats {
	if (pageCount !== null) return summarizePages(sittings, pageCount, position, pageOf);
	const mode = dominantMode(sittings);
	const isRsvp = mode === "rsvp";
	const own = speedOf(sittings, isRsvp);
	const wpm = wpmFrom(own.words, own.ms);
	const average = model && mode ? modeAverage(model, mode) : null;
	const first = sittings[0];
	const last = sittings[sittings.length - 1];

	let rsvp: SummaryStats["rsvp"] = null;
	if (isRsvp && wpm !== null && model && model.reading.source !== "default") {
		const baselineWpm = model.reading.wpm;
		const savedMs = rsvpTimeSavedMs(own.words, baselineWpm, wpm);
		if (savedMs > 0) {
			rsvp = { savedMs, rsvpMs: own.ms, baselineMs: own.ms + savedMs, baselineWpm };
		}
	}

	const words = sittings.reduce((sum, s) => sum + s.wordsRead, 0);
	let from: number | undefined = first?.startWord;
	let to: number | undefined = last?.endWord;
	if (first && position !== null) {
		const lowest = Math.min(...sittings.map((s) => s.startWord));
		from = Math.min(position, Math.max(lowest, position - words));
		to = position;
	}
	return {
		isRsvp,
		activeMs: sittings.reduce((sum, s) => sum + s.durationMs, 0),
		words,
		pages: null,
		wpm,
		deltaWpm: wpm !== null && average !== null ? wpm - average : null,
		fromPercent: from !== undefined ? percentOf(from, wordCount) : null,
		toPercent: to !== undefined ? percentOf(to, wordCount) : null,
		rsvp,
	};
}

/** Today's minutes before this sitting, and the total with it. */
export function todayMinutes(
	todayMs: number,
	sittingMs: number,
): { earlier: number; total: number } {
	// The sitting's last write may not have landed in today's totals yet.
	const total = Math.max(todayMs, sittingMs);
	// Whole minutes down, as Stats and Sessions show them, so the same day reads the same.
	return { earlier: Math.floor((total - sittingMs) / 60_000), total: Math.floor(total / 60_000) };
}
