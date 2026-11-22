import { z } from "zod";

/** The revision every book starts at; content without a stated revision is this one. */
export const FIRST_CONTENT_REV = 1;
export const MAX_CONTENT_REV = 10_000;

/**
 * Whether a holder of revision `heldRev` reads other words than a row whose
 * text last changed at `textRev`: identity revisions in between keep the words.
 */
export function textChangedSince(textRev: number, heldRev: number): boolean {
	return textRev > heldRev;
}

// Each field at most 2^30, so every translated position (at most `to + length - 1`) fits a Postgres integer.
const MAX_RUN_FIELD = 2 ** 30;

/** Old words `[from, from + length)` are new words `[to, to + length)`. */
export const EqualRunSchema = z.object({
	from: z.number().int().nonnegative().max(MAX_RUN_FIELD),
	to: z.number().int().nonnegative().max(MAX_RUN_FIELD),
	length: z.number().int().positive().max(MAX_RUN_FIELD),
});
export type EqualRun = z.infer<typeof EqualRunSchema>;

export const MAX_EQUAL_RUNS = 100_000;

// Room for the few runs a short text needs; past that a map is no larger than its text.
const MAP_SLACK_CHARS = 1024;

/** Whether the server takes a map this size for a text this long. */
export function fitsItsText(runs: readonly EqualRun[], content: string): boolean {
	return JSON.stringify(runs).length <= content.length + MAP_SLACK_CHARS;
}

/** The map of an identity revision: every word keeps its number. */
export function identityMap(wordCount: number): EqualRun[] {
	return wordCount > 0 ? [{ from: 0, to: 0, length: wordCount }] : [];
}

export function isIdentityMap(runs: readonly EqualRun[], wordCount: number): boolean {
	if (wordCount === 0) return runs.length === 0;
	const [only] = runs;
	return runs.length === 1 && only?.from === 0 && only.to === 0 && only.length === wordCount;
}

function isMonotone(runs: readonly EqualRun[]): boolean {
	for (let i = 1; i < runs.length; i++) {
		const prev = runs[i - 1] as EqualRun;
		const run = runs[i] as EqualRun;
		if (run.from < prev.from + prev.length || run.to < prev.to + prev.length) return false;
	}
	return true;
}

/**
 * How word positions of revision `fromRev` land in the revision it leads to:
 * the equal runs the aligner found, ascending and non-overlapping on both
 * sides. Words outside every run were deleted (old side) or added (new side).
 */
export const BookRevisionMapSchema = z.object({
	fromRev: z.number().int().min(FIRST_CONTENT_REV),
	runs: z.array(EqualRunSchema).max(MAX_EQUAL_RUNS).refine(isMonotone, {
		message: "runs must ascend without overlap on both sides",
	}),
});
export type BookRevisionMap = z.infer<typeof BookRevisionMapSchema>;

/** `exact` is false when the word was deleted and the position snapped to a surviving one. */
export type TranslatedPosition = { position: number; exact: boolean };

/**
 * Where a deleted word snaps to: the nearest surviving word, or the next one
 * after it (a range's start) or before it (a range's end), so a range never
 * grows over words it did not cover.
 */
export type SnapDirection = "nearest" | "forward" | "backward";

/** Where an old-revision word position lands in the next revision. */
export function translateWordPosition(
	runs: readonly EqualRun[],
	position: number,
	snap: SnapDirection = "nearest",
): TranslatedPosition {
	let lo = 0;
	let hi = runs.length - 1;
	let before: EqualRun | undefined;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const run = runs[mid] as EqualRun;
		if (run.from <= position) {
			before = run;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	if (before && position < before.from + before.length) {
		return { position: before.to + (position - before.from), exact: true };
	}
	const after = runs[lo];
	if (!before && !after) return { position: 0, exact: false };
	const lastOfBefore = before ? before.to + before.length - 1 : undefined;
	if (!after || (before && snap === "backward")) {
		return { position: lastOfBefore as number, exact: false };
	}
	if (!before || snap === "forward") return { position: after.to, exact: false };
	const behind = position - (before.from + before.length - 1);
	const ahead = after.from - position;
	return { position: behind < ahead ? (lastOfBefore as number) : after.to, exact: false };
}

/** Translates through consecutive maps, oldest first; inexact once any step snapped. */
export function translateThroughRevisions(
	maps: readonly Pick<BookRevisionMap, "runs">[],
	position: number,
	snap: SnapDirection = "nearest",
): TranslatedPosition {
	let result: TranslatedPosition = { position, exact: true };
	for (const map of maps) {
		const step = translateWordPosition(map.runs, result.position, snap);
		result = { position: step.position, exact: result.exact && step.exact };
	}
	return result;
}

export type RevisionTranslator = (position: number, snap?: SnapDirection) => TranslatedPosition;

/**
 * Translation of words of `fromRev` into `toRev`, in either direction, given
 * each revision's map keyed by the revision it leads to; null when one is
 * missing. Read backwards, a map's runs swap sides and stay monotone.
 */
export function translatorBetweenRevisions(
	mapsByRev: ReadonlyMap<number, readonly EqualRun[]>,
	fromRev: number,
	toRev: number,
): RevisionTranslator | null {
	const steps: Pick<BookRevisionMap, "runs">[] = [];
	for (let rev = fromRev + 1; rev <= toRev; rev++) {
		const runs = mapsByRev.get(rev);
		if (!runs) return null;
		steps.push({ runs: runs as EqualRun[] });
	}
	for (let rev = fromRev; rev > toRev; rev--) {
		const runs = mapsByRev.get(rev);
		if (!runs) return null;
		steps.push({ runs: runs.map((r) => ({ from: r.to, to: r.from, length: r.length })) });
	}
	return (position, snap) => translateThroughRevisions(steps, position, snap);
}

export type RangeAnchor = {
	startWord: number;
	startCharInWord: number;
	endWord: number;
	endCharInWord: number;
};

/**
 * A highlight-like range carried into another revision. A snapped end lands on
 * another word, so its character offset becomes the whole word (0). Snapped
 * ends move inward, so a range never grows over words it did not cover.
 */
export function shiftedRange(
	shift: RevisionTranslator,
	h: RangeAnchor,
): RangeAnchor & { anchorSnapped: boolean } {
	const start = shift(h.startWord, "forward");
	const end = shift(h.endWord, "backward");
	return {
		startWord: start.position,
		startCharInWord: start.exact ? h.startCharInWord : 0,
		endWord: Math.max(start.position, end.position),
		endCharInWord: end.exact ? h.endCharInWord : 0,
		anchorSnapped: !start.exact || !end.exact,
	};
}

export type SessionAnchor = { startWord: number; endWord: number; furthestWord?: number | null };

export function shiftedSession(shift: RevisionTranslator, s: SessionAnchor): SessionAnchor {
	return {
		startWord: shift(s.startWord).position,
		endWord: shift(s.endWord).position,
		furthestWord: s.furthestWord == null ? s.furthestWord : shift(s.furthestWord).position,
	};
}

/** One-off {@link translatorBetweenRevisions}. */
export function translateBetweenRevisions(
	mapsByRev: ReadonlyMap<number, readonly EqualRun[]>,
	fromRev: number,
	toRev: number,
	position: number,
): TranslatedPosition | null {
	return translatorBetweenRevisions(mapsByRev, fromRev, toRev)?.(position) ?? null;
}
