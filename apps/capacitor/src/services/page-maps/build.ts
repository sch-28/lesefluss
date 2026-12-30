import { type TokenizerVersion, v1Spelling, WordIndex } from "@lesefluss/core";

/** "lead": the page's first words are in the text as they are; "aligned": found from a later run of them; "unlinked": not found. */
export type PageLinkStatus = "lead" | "aligned" | "unlinked";

export type PageMap = {
	/** Each page's first word in the book's words; null for an unlinked page. Strictly increasing over the linked ones. */
	starts: (number | null)[];
	status: PageLinkStatus[];
};

/** Enough words that a match is no coincidence, few enough that a short page still has them. */
const LEAD_TOKENS = 8;
/** A run this long rarely matches by chance (the aligner's trusted run). */
const MIN_RUN = 4;
const WINDOW_SLACK_WORDS = 1000;
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/gu;

export function wordsOf(text: string, version: TokenizerVersion): string[] {
	return WordIndex.build(text, version)
		.listEntries()
		.map((entry) => entry.word);
}

/** Case, accents, punctuation and v1/v2 spelling differ between the importer's text and the renderer's. */
export function fold(word: string): string {
	return v1Spelling(word).normalize("NFD").replace(NOT_LETTER_OR_DIGIT, "").toLowerCase();
}

/**
 * Links each page, from the text it opens with (`leads`, in page order), to the
 * word of the book where it begins. The search moves forward only and within a
 * bounded window past the last linked page, so a page can neither jump back nor
 * link to a far-off repeat of its words. A page whose words are not found stays
 * unlinked. Throws when the result breaks the map's invariant.
 */
export function buildPageMap(
	bookWords: readonly string[],
	leads: readonly string[],
	version: TokenizerVersion,
): PageMap {
	const folded = bookWords.map(fold);
	const wordsPerPage = leads.length ? bookWords.length / leads.length : 0;
	const starts: (number | null)[] = [];
	const status: PageLinkStatus[] = [];
	let cursor = 0;
	let pagesSinceLink = 0;
	for (const lead of leads) {
		pagesSinceLink++;
		const tokens = wordsOf(lead, version)
			.slice(0, LEAD_TOKENS + MIN_RUN)
			.map(fold);
		const windowEnd = Math.min(
			folded.length,
			cursor + Math.ceil(3 * wordsPerPage * pagesSinceLink) + WINDOW_SLACK_WORDS,
		);
		const exact = tokens.length
			? findRun(folded, tokens.slice(0, LEAD_TOKENS), cursor, windowEnd)
			: null;
		const start = exact ?? findLaterRun(folded, tokens, cursor, windowEnd);
		if (start === null) {
			starts.push(null);
			status.push("unlinked");
			continue;
		}
		starts.push(start);
		status.push(exact !== null ? "lead" : "aligned");
		cursor = start + 1;
		pagesSinceLink = 0;
	}
	const map = { starts, status };
	assertPageMap(map, bookWords.length);
	return map;
}

function findRun(
	folded: readonly string[],
	run: readonly string[],
	from: number,
	to: number,
): number | null {
	outer: for (let at = from; at + run.length <= to; at++) {
		for (let k = 0; k < run.length; k++) {
			if (folded[at + k] !== run[k]) continue outer;
		}
		return at;
	}
	return null;
}

/**
 * For a page whose first words the text lacks (a running header, a word split
 * differently): the earliest run of its words that starts among its first ones.
 * The page begins where that run does.
 */
function findLaterRun(
	folded: readonly string[],
	tokens: readonly string[],
	from: number,
	to: number,
): number | null {
	if (tokens.length < MIN_RUN) return null;
	for (let skip = 1; skip < LEAD_TOKENS && skip + MIN_RUN <= tokens.length; skip++) {
		const at = findRun(folded, tokens.slice(skip, skip + MIN_RUN), from, to);
		if (at !== null) return at;
	}
	return null;
}

/** The page `word` is on: the last linked page starting at or before it; null before the first one. */
export function pageLocator(map: PageMap): (word: number) => number | null {
	const pages: number[] = [];
	const starts: number[] = [];
	map.starts.forEach((start, page) => {
		if (start === null) return;
		pages.push(page);
		starts.push(start);
	});
	return (word) => {
		let lo = 0;
		let hi = starts.length - 1;
		let found: number | null = null;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (starts[mid] <= word) {
				found = pages[mid];
				lo = mid + 1;
			} else {
				hi = mid - 1;
			}
		}
		return found;
	};
}

/** Throws unless every linked start lies in the book, rises strictly, and maps back to its own page. */
export function assertPageMap(map: PageMap, wordCount: number): void {
	if (map.starts.length !== map.status.length) {
		throw new Error("page map: starts and status differ in length");
	}
	let previous = -1;
	map.starts.forEach((start, page) => {
		if ((start === null) !== (map.status[page] === "unlinked")) {
			throw new Error(`page map: page ${page} is ${map.status[page]} with start ${start}`);
		}
		if (start === null) return;
		if (!Number.isInteger(start) || start < 0 || start >= wordCount) {
			throw new Error(`page map: page ${page} starts outside the book (${start} of ${wordCount})`);
		}
		if (start <= previous) {
			throw new Error(`page map: page ${page} starts at ${start}, not after ${previous}`);
		}
		previous = start;
	});
	const pageOf = pageLocator(map);
	map.starts.forEach((start, page) => {
		if (start !== null && pageOf(start) !== page) {
			throw new Error(`page map: word ${start} is not on page ${page}`);
		}
	});
}
