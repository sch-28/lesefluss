import {
	type EqualRun,
	MAX_SYNCED_JSON_CHARS,
	MAX_SYNCED_MARKUP_CHARS,
	type RevisionTranslator,
	type SyncBookmark,
	type SyncHighlight,
	type SyncPayload,
	type SyncReadingGoal,
	type SyncReadingSession,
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
	const at = wordIn(shift, revise.wordCount);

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
	Object.assign(payload, shiftedBookAnchors(payload, revise.bookId, shift, revise.wordCount));
	return true;
}

/** A word carried through `shift`, kept on the text of `wordCount` words. */
export function wordIn(shift: RevisionTranslator, wordCount: number): (word: number) => number {
	const lastWord = Math.max(0, wordCount - 1);
	return (word) => Math.min(shift(word).position, lastWord);
}

type BookAnchors = {
	highlights?: (SyncHighlight & { anchorSnapped?: boolean })[];
	readingSessions?: SyncReadingSession[];
	readingGoals?: SyncReadingGoal[];
	bookmarks?: SyncBookmark[];
};

/**
 * Every anchor of the book counted through `shift` in a text of `wordCount`
 * words. `flagSnapped` marks the highlights an end of which snapped off a
 * deleted word, for a caller that re-finds them; a push carries no flag.
 */
export function shiftedBookAnchors<D extends BookAnchors>(
	data: D,
	bookId: string,
	shift: RevisionTranslator,
	wordCount: number,
	{ flagSnapped = false }: { flagSnapped?: boolean } = {},
): Pick<D, keyof BookAnchors> {
	const at = wordIn(shift, wordCount);
	return {
		highlights: data.highlights?.map((h) => {
			if (h.bookId !== bookId) return h;
			const { anchorSnapped, ...range } = shiftedRange(shift, h);
			return flagSnapped ? { ...h, ...range, anchorSnapped } : { ...h, ...range };
		}),
		readingSessions: data.readingSessions?.map((s) =>
			s.bookId === bookId ? { ...s, ...shiftedSession(shift, s) } : s,
		),
		readingGoals: data.readingGoals?.map((g) =>
			g.bookId === bookId
				? { ...g, startWord: at(g.startWord), planStartWord: at(g.planStartWord) }
				: g,
		),
		bookmarks: data.bookmarks?.map((b) => (b.bookId === bookId ? { ...b, word: at(b.word) } : b)),
	} as Pick<D, keyof BookAnchors>;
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
				chapters: revise.chapters,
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
