import {
	type EqualRun,
	MAX_SYNCED_JSON_CHARS,
	MAX_SYNCED_MARKUP_CHARS,
	type RevisionTranslator,
	type SyncPayload,
	shiftedRange,
	shiftedSession,
	translateWordPosition,
} from "@lesefluss/core";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import { carryPendingPosition } from "../pending-position";
import { queryClient } from "../query-client";
import { claimBookText } from "./revision-intake";

/** A new revision of a book's text this device made: an upgrade, never a pull. */
export type BookRevise = {
	bookId: string;
	/** The revision the device holds; the revision follows it. */
	fromRev: number;
	content: string;
	/** Serialized book format markup over `content`. */
	markup: string | null;
	chapters: string | null;
	linkRanges: string | null;
	tokenizerVersion: number;
	wordCount: number;
	/** UTF-8 bytes of `content`. */
	size: number;
	contentHash: string;
	/** From `fromRev`'s words to `content`'s. */
	runs: EqualRun[];
	/** The same text and tokenizer as `fromRev`, which only the markup changes: an identity revision. */
	keepsText: boolean;
	importerVersion: number;
};

/**
 * The payload with the book's entry as its next revision: the new text, its
 * map, and every anchor of the book counted in it. The server stores anchors
 * in the entry's revision, so they move with the entry, never after it.
 * False when the payload has no entry of the book.
 */
export function revisePayload(payload: SyncPayload, revise: BookRevise): boolean {
	const index = payload.books.findIndex((b) => b.bookId === revise.bookId && !b.deleted);
	const entry = payload.books[index];
	if (!entry) return false;
	const shift: RevisionTranslator = (position, snap) =>
		translateWordPosition(revise.runs, position, snap);
	const lastWord = Math.max(0, revise.wordCount - 1);
	const at = (word: number) => Math.min(shift(word).position, lastWord);

	payload.books[index] = {
		...entry,
		content: revise.content,
		markup: fitting(revise.markup, MAX_SYNCED_MARKUP_CHARS),
		chapters: fitting(revise.chapters, MAX_SYNCED_JSON_CHARS),
		linkRanges: fitting(revise.linkRanges, MAX_SYNCED_JSON_CHARS),
		tokenizerVersion: revise.tokenizerVersion,
		wordCount: revise.wordCount > 0 ? revise.wordCount : null,
		fileSize: revise.size,
		contentRev: revise.fromRev + 1,
		contentHash: revise.contentHash,
		revisionMap: { fromRev: revise.fromRev, runs: revise.runs },
		wordPosition: at(entry.wordPosition),
	};
	payload.highlights = payload.highlights.map((h) =>
		h.bookId === revise.bookId ? { ...h, ...withoutSnapFlag(shiftedRange(shift, h)) } : h,
	);
	payload.readingSessions = payload.readingSessions?.map((s) =>
		s.bookId === revise.bookId ? { ...s, ...shiftedSession(shift, s) } : s,
	);
	payload.readingGoals = payload.readingGoals?.map((g) =>
		g.bookId === revise.bookId
			? { ...g, startWord: at(g.startWord), planStartWord: at(g.planStartWord) }
			: g,
	);
	payload.bookmarks = payload.bookmarks?.map((b) =>
		b.bookId === revise.bookId ? { ...b, word: at(b.word) } : b,
	);
	return true;
}

function withoutSnapFlag<T extends { anchorSnapped: boolean }>(range: T): Omit<T, "anchorSnapped"> {
	const { anchorSnapped: _, ...rest } = range;
	return rest;
}

function fitting(value: string | null, max: number): string | null {
	return value !== null && value.length <= max ? value : null;
}

/**
 * Takes a revision this device made into the book: `toRev` once the server
 * recorded it, `fromRev` itself for a book no server holds, whose first
 * upload then carries the new text as the only one. A text kept word for word
 * moves no anchor and needs no device re-send.
 */
export async function takeInRevision(revise: BookRevise, toRev: number): Promise<boolean> {
	const taken = revise.keepsText
		? await queries.takeInIdentityRevision({
				bookId: revise.bookId,
				fromRev: revise.fromRev,
				toRev,
				markup: revise.markup,
				importerVersion: revise.importerVersion,
			})
		: await queries.takeInBookRevision({
				bookId: revise.bookId,
				fromRev: revise.fromRev,
				toRev,
				content: revise.content,
				chapters: revise.chapters,
				linkRanges: revise.linkRanges,
				tokenizerVersion: revise.tokenizerVersion,
				markup: revise.markup,
				importerVersion: revise.importerVersion,
				maps: [revise.runs],
				aligned: toRev === revise.fromRev,
				claim: () => claimBookText(revise.bookId),
			});
	if (taken) {
		carryPendingPosition(revise.bookId, revise.fromRev, toRev, (word) =>
			revise.keepsText ? word : translateWordPosition(revise.runs, word).position,
		);
	}
	if (taken) {
		await queryClient.invalidateQueries({ queryKey: bookKeys.detail(revise.bookId) });
		void queryClient.invalidateQueries({ queryKey: bookKeys.content(revise.bookId) });
	}
	return taken;
}
