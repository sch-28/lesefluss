import { BOOK_SERIES_INDEX_MAX, BOOK_SERIES_NAME_MAX, normalizeSeriesKey } from "@lesefluss/core";

/**
 * One comic issue as reading lists and bundle names spell it. `number` is
 * canonical: no leading zeros, a letter suffix upper-cased after a dot
 * ("24.NOW", "14.AU"), a decimal kept ("0.1"). `year` is the year the source
 * puts in parentheses: a volume's start year in "Avengers (2012)", but a cover
 * year in reading-order lines ("Fantastic Four #573 (2010)") and bundle names
 * that span several years. It only hints at the volume where sources disagree
 * on Vol. numbers, so matching may prefer it but never refuse on it.
 */
export type IssueKey = {
	seriesKey: string;
	series: string;
	volume: string | null;
	number: string;
	year: number | null;
};

export type IssueLine = {
	series: string;
	volume: string | null;
	numbers: string[];
	year: number | null;
};

/** Upper bound of issues one range or list may expand to, so "#1-99999" cannot flood a list. */
export const ISSUE_SPEC_MAX = 500;

const DOTTED_ABBREVIATION = /(?:\p{L}\.){2,}(?:\p{L}(?!\p{L}))?/gu;

/**
 * Series key for comic names: dotted abbreviations collapse first, so
 * "S.H.I.E.L.D." and "SHIELD" are one series and "U.S.Avengers" reads "US Avengers".
 */
export function comicSeriesKey(name: string): string | null {
	const collapsed = name.replace(DOTTED_ABBREVIATION, (match, offset: number, whole: string) => {
		const letters = match.replace(/\./g, "");
		return /\p{L}/u.test(whole.charAt(offset + match.length)) ? `${letters} ` : letters;
	});
	return normalizeSeriesKey(collapsed);
}

/** Longest line a reading list may hold; past it a line is never run through a pattern. */
export const READING_ORDER_LINE_MAX = 300;

const VOLUME = /\s*\bVol(?:ume)?\b\.?\s*(\d{1,4})\b/i;

const TRAILING_PUNCTUATION = new Set([" ", ",", ":", ";", "–", "—", "-"]);

/** Drops trailing separators by scanning back once; an anchored `[…]+$` pattern backtracks quadratically. */
export function trimTrailingSeparators(text: string): string {
	let end = text.length;
	while (end > 0 && TRAILING_PUNCTUATION.has(text.charAt(end - 1))) end--;
	return text.slice(0, end);
}

/** Splits "Captain America Vol. 9 Annual" into its series ("Captain America Annual") and volume ("9"). */
export function splitSeriesName(raw: string): { series: string; volume: string | null } | null {
	const volume = VOLUME.exec(raw)?.[1] ?? null;
	const series = trimTrailingSeparators(
		raw
			.replace(VOLUME, " ")
			.replace(/\bAnnaul\b/gi, "Annual")
			.replace(/\s+/g, " ")
			.trim(),
	)
		.slice(0, BOOK_SERIES_NAME_MAX)
		.trim();
	if (!/\p{L}|\p{N}/u.test(series) || series.includes("#")) return null;
	return { series, volume: volume === null ? null : String(Number(volume)) };
}

const TOKEN = /^(?:(\d{1,6})(?:\.(\d{1,3}))?(?:[.-]?([a-z]{1,5}))?|(½))$/i;

type Token = { whole: number; decimal: string | null; suffix: string | null };

function tokenOf(raw: string): Token | null {
	const match = TOKEN.exec(raw.trim());
	if (!match) return null;
	if (match[4]) return { whole: 0, decimal: "5", suffix: null };
	return {
		whole: Number(match[1]),
		decimal: match[2] ?? null,
		suffix: match[3]?.toUpperCase() ?? null,
	};
}

const canonical = ({ whole, decimal, suffix }: Token): string =>
	`${whole}${decimal === null ? "" : `.${decimal}`}${suffix === null ? "" : `.${suffix}`}`;

function rangeOf(from: Token, to: Token): string[] | null {
	const plain = (token: Token) => token.decimal === null && token.suffix === null;
	if (plain(from) && plain(to)) {
		if (to.whole < from.whole || to.whole - from.whole >= ISSUE_SPEC_MAX) return null;
		return Array.from({ length: to.whole - from.whole + 1 }, (_, i) => String(from.whole + i));
	}
	if (
		from.whole === to.whole &&
		from.decimal !== null &&
		to.decimal !== null &&
		!from.suffix &&
		!to.suffix
	) {
		const start = Number(from.decimal);
		const end = Number(to.decimal);
		if (from.decimal.length !== to.decimal.length || end < start) return null;
		return Array.from({ length: end - start + 1 }, (_, i) => `${from.whole}.${start + i}`);
	}
	if (
		from.suffix !== null &&
		from.suffix === to.suffix &&
		from.decimal === null &&
		to.decimal === null
	) {
		if (to.whole < from.whole || to.whole - from.whole >= ISSUE_SPEC_MAX) return null;
		return Array.from(
			{ length: to.whole - from.whole + 1 },
			(_, i) => `${from.whole + i}.${from.suffix}`,
		);
	}
	if (from.decimal !== null && from.decimal === to.decimal && !from.suffix && !to.suffix) {
		if (to.whole < from.whole || to.whole - from.whole >= ISSUE_SPEC_MAX) return null;
		return Array.from(
			{ length: to.whole - from.whole + 1 },
			(_, i) => `${from.whole + i}.${from.decimal}`,
		);
	}
	// "20-25.NOW", "11-12.1": the plain run, then the special issue that ends it.
	if (plain(from) && !plain(to) && to.whole >= from.whole && to.whole - from.whole < ISSUE_SPEC_MAX)
		return [
			...Array.from({ length: to.whole - from.whole + 1 }, (_, i) => String(from.whole + i)),
			canonical(to),
		];
	// "16.NOW-17": the special issue, then the plain ones after it.
	if (plain(to) && to.whole > from.whole && to.whole - from.whole < ISSUE_SPEC_MAX)
		return [
			canonical(from),
			...Array.from({ length: to.whole - from.whole }, (_, i) => String(from.whole + 1 + i)),
		];
	return null;
}

/**
 * Expands an issue spec ("5-9", "0.1,1-4", "50-57, #50.LR-54.LR", "16.NOW-17")
 * to canonical numbers in order; null when any part is not an issue number.
 */
export function parseIssueNumbers(spec: string): string[] | null {
	const parts = spec
		.trim()
		.replace(/^#/, "")
		.split(/\s*,\s*#?/);
	const numbers: string[] = [];
	for (const part of parts) {
		if (!part) return null;
		const single = tokenOf(part);
		if (single) {
			numbers.push(canonical(single));
		} else {
			const dash = /^(.+?)\s*[-–]\s*(\d.*)$/.exec(part);
			const from = dash ? tokenOf(dash[1]) : null;
			const to = dash ? tokenOf(dash[2]) : null;
			const range = from && to ? rangeOf(from, to) : null;
			if (!range) return null;
			numbers.push(...range);
		}
		if (numbers.length > ISSUE_SPEC_MAX) return null;
	}
	return numbers.length ? numbers : null;
}

/** The number a collection entry can link by: only a plain or decimal one. */
export function issueNumberValue(number: string): number | null {
	if (!/^\d{1,6}(?:\.\d{1,3})?$/.test(number)) return null;
	const value = Number(number);
	return value <= BOOK_SERIES_INDEX_MAX ? value : null;
}

const ISSUE_LINE =
	/^(?<name>[^#]+?)\s*#\s*(?<spec>[^(:]+?)\s*(?:\((?<year>\d{4})(?:[-–]\d{2,4})?\))?\s*(?:(?:\s[-–—]|:)\s(?!\d).*|\.)?$/;

/**
 * One issue line of a reading list ("Avengers Vol. 5 #35", "Infinity: Against
 * the Tide #1 (2013)", "Age of Ultron #10 - First appearance of Angela").
 * Null for prose and anything else that is not exactly one series with numbers.
 */
export function parseIssueLine(line: string): IssueLine | null {
	const text = line.replace(/\s+/g, " ").trim();
	if (text.length > READING_ORDER_LINE_MAX) return null;
	const match = ISSUE_LINE.exec(text);
	if (!match?.groups) return null;
	const name = splitSeriesName(match.groups.name);
	const numbers = parseIssueNumbers(match.groups.spec);
	if (!name || !numbers) return null;
	const year = match.groups.year ? Number(match.groups.year) : null;
	return { ...name, numbers, year };
}

export function issueKeysOf(line: IssueLine): IssueKey[] {
	const seriesKey = comicSeriesKey(line.series);
	if (!seriesKey) return [];
	return line.numbers.map((number) => ({
		seriesKey,
		series: line.series,
		volume: line.volume,
		number,
		year: line.year,
	}));
}
