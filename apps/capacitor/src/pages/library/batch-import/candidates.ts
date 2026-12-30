/**
 * Pure candidate-list logic for a folder import: what the review grid shows,
 * what is selected, and what is already in the library.
 *
 * Kept apart from the hook so the parts that can actually be wrong are testable
 * without mounting a sheet.
 */

import type { BookFileFormat, BookProbe } from "@lesefluss/book-import";
import { titleFromFileName } from "@lesefluss/book-import";
import type { ScannedFile } from "../../../services/book-import";

export type Candidate = {
	file: ScannedFile;
	/** Absent until the file has been probed; the grid renders before that. */
	probe?: BookProbe;
	selected: boolean;
	/**
	 * Set once the reader toggles this card. A probe landing afterwards must not
	 * silently undo a deliberate choice.
	 */
	touched: boolean;
	/** What All / None last asked for; an untouched card is selected when this
	 *  holds and it is no duplicate. */
	wanted: boolean;
	/** The file's fingerprint, once probed: the one the single-file import checks. */
	sha256?: string;
	/** The live book in the library that has this very file. */
	libraryBookId?: string | null;
};

/** Why a card would add a book twice: it is in the library, or an earlier card of this scan is the same file. */
export type DuplicateKind = "library" | "scan";

/** What a probe learned about the file itself, besides its metadata. */
export type ProbedFile = { sha256: string; libraryBookId: string | null };

/** Identity within one scan. See `ScannedFile.id` for why the path won't do. */
export function candidateKey(candidate: Candidate): string {
	return candidate.file.id;
}

/** What the card shows: the probed title once known, the filename until then. */
export function candidateTitle(candidate: Candidate): string {
	return candidate.probe?.title ?? titleFromFileName(candidate.file.name);
}

/**
 * Titles are compared case-insensitively with runs of whitespace collapsed, so
 * "The  Iliad" and "the iliad" count as the same book. Deliberately not
 * punctuation-insensitive: "Vol. 1" and "Vol 1" are plausibly different books,
 * and a false duplicate silently deselects something the reader wanted.
 */
export function normalizeTitle(title: string): string {
	return title.trim().replace(/\s+/g, " ").toLowerCase();
}

export function duplicateOf(
	candidate: Candidate,
	candidates: readonly Candidate[],
	existingTitles: ReadonlySet<string>,
): DuplicateKind | null {
	if (candidate.libraryBookId || existingTitles.has(normalizeTitle(candidateTitle(candidate))))
		return "library";
	const { sha256 } = candidate;
	if (!sha256) return null;
	for (const other of candidates) {
		if (other === candidate || candidateKey(other) === candidateKey(candidate)) return null;
		if (other.sha256 === sha256) return "scan";
	}
	return null;
}

/**
 * A duplicate stays unticked, except when the import joins a collection and the
 * library has this very file: that book then joins without a second copy.
 */
function isSkipped(
	candidate: Candidate,
	candidates: readonly Candidate[],
	existingTitles: ReadonlySet<string>,
	joinsOwned: boolean,
): boolean {
	if (joinsOwned && candidate.libraryBookId) return false;
	return duplicateOf(candidate, candidates, existingTitles) !== null;
}

/** Every duplicate card's kind, by its key. */
export function duplicatesOf(
	candidates: readonly Candidate[],
	existingTitles: ReadonlySet<string>,
): ReadonlyMap<string, DuplicateKind> {
	const duplicates = new Map<string, DuplicateKind>();
	for (const candidate of candidates) {
		const kind = duplicateOf(candidate, candidates, existingTitles);
		if (kind) duplicates.set(candidateKey(candidate), kind);
	}
	return duplicates;
}

/** Cards whose file another card of the scan also holds: each names its file, so the user can tell them apart (L-50). */
export function twinFileKeys(candidates: readonly Candidate[]): ReadonlySet<string> {
	const counts = new Map<string, number>();
	for (const c of candidates) if (c.sha256) counts.set(c.sha256, (counts.get(c.sha256) ?? 0) + 1);
	return new Set(
		candidates
			.filter((c) => c.sha256 && (counts.get(c.sha256) ?? 0) > 1)
			.map((c) => candidateKey(c)),
	);
}

export function toCandidates(
	files: ScannedFile[],
	existingTitles: ReadonlySet<string> = new Set(),
): Candidate[] {
	const candidates = files.map(
		(file): Candidate => ({ file, selected: true, touched: false, wanted: true }),
	);
	return candidates.map((candidate) => ({
		...candidate,
		selected: !duplicateOf(candidate, candidates, existingTitles),
	}));
}

/**
 * Attach a probe result to one candidate, deselecting it if the probe shows it
 * to be a duplicate: a title or file already in the library, or the same file
 * as an earlier card. An untouched card follows what the probe reveals; a
 * touched one keeps whatever the reader chose.
 */
export function applyProbe(
	candidates: Candidate[],
	key: string,
	probe: BookProbe,
	existingTitles: ReadonlySet<string>,
	file?: ProbedFile,
	joinsOwned = false,
): Candidate[] {
	const probed = candidates.map((candidate) =>
		candidateKey(candidate) === key ? { ...candidate, probe, ...file } : candidate,
	);
	return probed.map((candidate) => {
		if (candidateKey(candidate) !== key || candidate.touched) return candidate;
		const skipped = isSkipped(candidate, probed, existingTitles, joinsOwned);
		return { ...candidate, selected: candidate.wanted && !skipped };
	});
}

export function toggleCandidate(candidates: Candidate[], key: string): Candidate[] {
	return candidates.map((candidate) =>
		candidateKey(candidate) === key
			? { ...candidate, selected: !candidate.selected, touched: true }
			: candidate,
	);
}

/**
 * Select or deselect every candidate, or every candidate of one format.
 * Duplicates stay unticked, now and when a later probe reveals one; only a
 * tap on the card itself picks a duplicate.
 */
export function setSelection(
	candidates: Candidate[],
	selected: boolean,
	existingTitles: ReadonlySet<string>,
	format?: BookFileFormat,
	joinsOwned = false,
): Candidate[] {
	return candidates.map((candidate) =>
		format === undefined || candidate.file.format === format
			? {
					...candidate,
					selected: selected && !isSkipped(candidate, candidates, existingTitles, joinsOwned),
					touched: false,
					wanted: selected,
				}
			: candidate,
	);
}

export type FormatCount = { format: BookFileFormat; total: number; selected: number };

/** Per-format tallies for the filter chips, in first-seen order. */
export function formatCounts(candidates: Candidate[]): FormatCount[] {
	const counts = new Map<BookFileFormat, FormatCount>();
	for (const candidate of candidates) {
		const entry = counts.get(candidate.file.format) ?? {
			format: candidate.file.format,
			total: 0,
			selected: 0,
		};
		entry.total += 1;
		if (candidate.selected) entry.selected += 1;
		counts.set(candidate.file.format, entry);
	}
	return [...counts.values()];
}
