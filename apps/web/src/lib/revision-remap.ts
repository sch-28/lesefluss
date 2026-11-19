import {
	type EqualRun,
	FIRST_CONTENT_REV,
	type RevisionTranslator,
	type SyncBook,
	type SyncBookmark,
	type SyncHighlight,
	type SyncReadingGoal,
	type SyncReadingSession,
	translatorBetweenRevisions,
} from "@lesefluss/core";
import { and, eq, gt, inArray, lte, or } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import {
	syncBookmarks,
	syncBookRevisions,
	syncBooks,
	syncHighlights,
	syncReadingGoals,
	syncReadingSessions,
} from "~/db/schema";
import type { RevisionClaim } from "./book-revisions";
import { type BookOrigin, originKey } from "./origin";

/** Revision maps of one origin, keyed by the revision each leads to. */
export type OriginMaps = ReadonlyMap<number, readonly EqualRun[]>;

export type SnapFlagged<T> = T & { anchorSnapped: boolean };

export type PushedAnchors = {
	books: SyncBook[];
	highlights: SyncHighlight[];
	readingSessions: SyncReadingSession[];
	readingGoals?: SyncReadingGoal[];
	bookmarks?: SyncBookmark[];
};

export type AnchorsAtRowRevisions = {
	books: SyncBook[];
	highlights: SnapFlagged<SyncHighlight>[];
	readingSessions: SyncReadingSession[];
	readingGoals?: SyncReadingGoal[];
	bookmarks?: SnapFlagged<SyncBookmark>[];
	/** Books whose anchors were left out: their revision could not be placed. */
	unplaced: Set<string>;
};

export type Shift = RevisionTranslator;

const exactly: Shift = (position) => ({ position, exact: true });

/** The stored maps of these origins leading to revisions in `(minRev, maxRev]`, by `originKey`. */
export async function revisionMapsOf(
	exec: DbExecutor,
	origins: (BookOrigin & { minRev: number; maxRev: number })[],
): Promise<Map<string, Map<number, EqualRun[]>>> {
	const out = new Map<string, Map<number, EqualRun[]>>();
	if (origins.length === 0) return out;
	const rows = await exec
		.select({
			originUserId: syncBookRevisions.originUserId,
			originBookId: syncBookRevisions.originBookId,
			rev: syncBookRevisions.rev,
			runs: syncBookRevisions.runs,
		})
		.from(syncBookRevisions)
		.where(
			or(
				...origins.map((o) =>
					and(
						eq(syncBookRevisions.originUserId, o.originUserId),
						eq(syncBookRevisions.originBookId, o.originBookId),
						gt(syncBookRevisions.rev, o.minRev),
						lte(syncBookRevisions.rev, o.maxRev),
					),
				),
			),
		);
	for (const row of rows) {
		const key = originKey(row);
		const maps = out.get(key) ?? new Map<number, EqualRun[]>();
		maps.set(row.rev, row.runs);
		out.set(key, maps);
	}
	return out;
}

/**
 * Translation between two revisions of one origin. With a map missing it is
 * the identity: for anchors already stored, one left where it was beats one
 * dropped.
 */
export function shiftBetween(maps: OriginMaps | undefined, fromRev: number, toRev: number): Shift {
	if (fromRev === toRev || !maps) return exactly;
	return translatorBetweenRevisions(maps, fromRev, toRev) ?? exactly;
}

type RowRevision = BookOrigin & {
	bookId: string;
	contentRev: number;
	wordPosition: number;
	deleted: boolean;
};

/** A book's anchors in the push: the revision they are counted in, and the one the row holds after it. */
type Placement = BookOrigin & { fromRev: number | null; toRev: number; storedRev: number | null };

/**
 * Carries a push onto the revisions its books are stored at, in the push's
 * transaction, between `recordRevisions` and the upserts:
 *
 * - a book whose content this push raises to a later revision has the
 *   account's stored anchors remapped to it first;
 * - anchors the push itself carries are in the revision `claims` names (the
 *   first, for a client that does not declare revisions) and are translated
 *   to the revision the row holds once the push has landed, through stored
 *   maps only. Where the claim is untrusted or no map leads to the row's
 *   revision, the book's entry and anchors are left out and reported in
 *   `unplaced`: anchors on the wrong words are worse than none.
 *
 * A deleted book's anchors (its row is a tombstone, or this push deletes it)
 * are stored as pushed and never left out: its text is gone, so their word
 * positions place nothing any more, while its sessions keep counting in stats
 * by their words and time. Translating them would also shift them again on
 * every push of a client that pulled them back.
 *
 * Neither moves an `updated_at`: a remap is no edit, and on `sync_books` that
 * stamp is the position's own revision. Anchors that snap out of deleted text
 * come back flagged.
 */
export async function anchorsAtRowRevisions(
	exec: DbExecutor,
	userId: string,
	push: PushedAnchors,
	claims: ReadonlyMap<string, RevisionClaim>,
	revisionsCapable: boolean,
): Promise<AnchorsAtRowRevisions> {
	const raisingTo = new Map<string, number>();
	for (const b of push.books) {
		const rev = b.contentRev ?? FIRST_CONTENT_REV;
		if (b.content != null && !b.deleted && !b.seriesId && rev > FIRST_CONTENT_REV) {
			raisingTo.set(b.bookId, Math.max(rev, raisingTo.get(b.bookId) ?? rev));
		}
	}
	const anchored = new Set([
		...push.books.filter((b) => !b.deleted).map((b) => b.bookId),
		...push.highlights.map((h) => h.bookId),
		...push.readingSessions.map((s) => s.bookId),
		...(push.readingGoals ?? []).map((g) => g.bookId),
		...(push.bookmarks ?? []).map((b) => b.bookId),
	]);
	const rows = await rowRevisions(exec, userId, [
		...raisingTo.keys(),
		...[...claims].filter(([, c]) => c.rev !== FIRST_CONTENT_REV).map(([id]) => id),
	]);

	const deletedInPush = new Set(push.books.filter((b) => b.deleted).map((b) => b.bookId));
	const placements = new Map<string, Placement>();
	for (const bookId of anchored) {
		const row = rows.get(bookId);
		if (row?.deleted || deletedInPush.has(bookId)) continue;
		const claim = claims.get(bookId);
		const toRev = Math.max(row?.contentRev ?? FIRST_CONTENT_REV, raisingTo.get(bookId) ?? 0);
		let fromRev: number | null = FIRST_CONTENT_REV;
		if (revisionsCapable) {
			// Without an entry the client did not say which text it holds.
			fromRev = claim ? claim.rev : toRev === FIRST_CONTENT_REV ? FIRST_CONTENT_REV : null;
			// The account never stored text past its row, so no client of it can
			// hold one, whatever hash it presents; this push's own raise counts.
			if (fromRev !== null && fromRev > toRev) fromRev = null;
		}
		const origin: BookOrigin = row ?? claim ?? { originUserId: userId, originBookId: bookId };
		placements.set(bookId, { ...origin, fromRev, toRev, storedRev: row?.contentRev ?? null });
	}
	const moving = [...placements.values()].filter(
		(p) => p.fromRev !== p.toRev || (p.storedRev !== null && p.storedRev !== p.toRev),
	);
	if (moving.length === 0) return { ...unflagged(push), unplaced: new Set() };

	const stored = await revisionMapsOf(
		exec,
		moving.map((p) => {
			const revs = [p.toRev, p.fromRev ?? p.toRev, p.storedRev ?? p.toRev];
			return { ...p, minRev: Math.min(...revs), maxRev: Math.max(...revs) };
		}),
	);
	for (const [bookId, p] of placements) {
		if (p.storedRev !== null && p.storedRev < p.toRev) {
			await remapStoredAnchors(
				exec,
				userId,
				bookId,
				shiftBetween(stored.get(originKey(p)), p.storedRev, p.toRev),
			);
		}
	}

	const shifts = new Map<string, Shift>();
	const unplaced = new Set<string>();
	for (const [bookId, p] of placements) {
		if (p.fromRev === p.toRev) continue;
		const shift =
			p.fromRev === null
				? null
				: translatorBetweenRevisions(stored.get(originKey(p)) ?? new Map(), p.fromRev, p.toRev);
		if (shift) shifts.set(bookId, shift);
		else unplaced.add(bookId);
	}
	const shiftFor = (bookId: string): Shift => shifts.get(bookId) ?? exactly;
	const placed = <T extends { bookId: string }>(anchors: T[]) =>
		anchors.filter((a) => !unplaced.has(a.bookId));

	return {
		books: push.books.flatMap((b) => {
			if (b.deleted) return [b];
			// The rest of the entry needs no placement, so only the position stays as stored.
			if (unplaced.has(b.bookId))
				return [{ ...b, wordPosition: rows.get(b.bookId)?.wordPosition ?? 0 }];
			const wordPosition = shiftFor(b.bookId)(b.wordPosition).position;
			return [wordPosition === b.wordPosition ? b : { ...b, wordPosition }];
		}),
		highlights: placed(push.highlights).map((h) => ({
			...h,
			...shiftedRange(shiftFor(h.bookId), h),
		})),
		readingSessions: placed(push.readingSessions).map((s) => ({
			...s,
			...shiftedSession(shiftFor(s.bookId), s),
		})),
		readingGoals:
			push.readingGoals &&
			placed(push.readingGoals).map((g) => {
				const shift = shiftFor(g.bookId);
				return {
					...g,
					startWord: shift(g.startWord).position,
					planStartWord: shift(g.planStartWord).position,
				};
			}),
		bookmarks:
			push.bookmarks &&
			placed(push.bookmarks).map((b) => {
				const moved = shiftFor(b.bookId)(b.word);
				return { ...b, word: moved.position, anchorSnapped: !moved.exact };
			}),
		unplaced,
	};
}

function unflagged(push: PushedAnchors): Omit<AnchorsAtRowRevisions, "unplaced"> {
	return {
		...push,
		highlights: push.highlights.map((h) => ({ ...h, anchorSnapped: false })),
		bookmarks: push.bookmarks?.map((b) => ({ ...b, anchorSnapped: false })),
	};
}

/**
 * The account's rows on a revision past the first, plus the named ones,
 * tombstones included. The first kind is normally empty, so a push without
 * revisions pays one cheap query.
 */
async function rowRevisions(
	exec: DbExecutor,
	userId: string,
	bookIds: string[],
): Promise<Map<string, RowRevision>> {
	const rows = await exec
		.select({
			bookId: syncBooks.bookId,
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
			contentRev: syncBooks.contentRev,
			wordPosition: syncBooks.wordPosition,
			deleted: syncBooks.deleted,
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				bookIds.length > 0
					? or(gt(syncBooks.contentRev, FIRST_CONTENT_REV), inArray(syncBooks.bookId, bookIds))
					: gt(syncBooks.contentRev, FIRST_CONTENT_REV),
			),
		);
	return new Map(rows.map((r) => [r.bookId, r]));
}

export type RangeAnchor = Pick<
	SyncHighlight,
	"startWord" | "startCharInWord" | "endWord" | "endCharInWord"
>;

/**
 * A snapped end lands on another word, so its character offset becomes the
 * whole word (0). Snapped ends move inward, so a range never grows over words
 * it did not cover.
 */
export function shiftedRange(shift: Shift, h: RangeAnchor): SnapFlagged<RangeAnchor> {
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

type SessionAnchor = { startWord: number; endWord: number; furthestWord?: number | null };

function shiftedSession(shift: Shift, s: SessionAnchor): SessionAnchor {
	return {
		startWord: shift(s.startWord).position,
		endWord: shift(s.endWord).position,
		furthestWord: s.furthestWord == null ? s.furthestWord : shift(s.furthestWord).position,
	};
}

/** Remaps one book's stored anchors in place; only rows that move are written. */
async function remapStoredAnchors(
	exec: DbExecutor,
	userId: string,
	bookId: string,
	shift: Shift,
): Promise<void> {
	const [book] = await exec
		.select({ wordPosition: syncBooks.wordPosition })
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
	if (book) {
		const wordPosition = shift(book.wordPosition).position;
		if (wordPosition !== book.wordPosition) {
			await exec
				.update(syncBooks)
				.set({ wordPosition })
				.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		}
	}

	const highlights = await exec
		.select({
			highlightId: syncHighlights.highlightId,
			startWord: syncHighlights.startWord,
			startCharInWord: syncHighlights.startCharInWord,
			endWord: syncHighlights.endWord,
			endCharInWord: syncHighlights.endCharInWord,
			anchorSnapped: syncHighlights.anchorSnapped,
		})
		.from(syncHighlights)
		.where(
			and(
				eq(syncHighlights.userId, userId),
				eq(syncHighlights.bookId, bookId),
				eq(syncHighlights.deleted, false),
			),
		);
	for (const h of highlights) {
		const moved = shiftedRange(shift, h);
		const anchorSnapped = h.anchorSnapped || moved.anchorSnapped;
		if (sameHighlight(h, moved) && anchorSnapped === h.anchorSnapped) continue;
		await exec
			.update(syncHighlights)
			.set({ ...moved, anchorSnapped })
			.where(and(eq(syncHighlights.userId, userId), eq(syncHighlights.highlightId, h.highlightId)));
	}

	const bookmarks = await exec
		.select({
			bookmarkId: syncBookmarks.bookmarkId,
			word: syncBookmarks.word,
			anchorSnapped: syncBookmarks.anchorSnapped,
		})
		.from(syncBookmarks)
		.where(
			and(
				eq(syncBookmarks.userId, userId),
				eq(syncBookmarks.bookId, bookId),
				eq(syncBookmarks.deleted, false),
			),
		);
	for (const b of bookmarks) {
		const moved = shift(b.word);
		const anchorSnapped = b.anchorSnapped || !moved.exact;
		if (moved.position === b.word && anchorSnapped === b.anchorSnapped) continue;
		await exec
			.update(syncBookmarks)
			.set({ word: moved.position, anchorSnapped })
			.where(and(eq(syncBookmarks.userId, userId), eq(syncBookmarks.bookmarkId, b.bookmarkId)));
	}

	const sessions = await exec
		.select({
			sessionId: syncReadingSessions.sessionId,
			startWord: syncReadingSessions.startWord,
			endWord: syncReadingSessions.endWord,
			furthestWord: syncReadingSessions.furthestWord,
		})
		.from(syncReadingSessions)
		.where(
			and(
				eq(syncReadingSessions.userId, userId),
				eq(syncReadingSessions.bookId, bookId),
				eq(syncReadingSessions.deleted, false),
			),
		);
	for (const s of sessions) {
		const moved = shiftedSession(shift, s);
		if (
			moved.startWord === s.startWord &&
			moved.endWord === s.endWord &&
			moved.furthestWord === s.furthestWord
		)
			continue;
		await exec
			.update(syncReadingSessions)
			.set(moved)
			.where(
				and(eq(syncReadingSessions.userId, userId), eq(syncReadingSessions.sessionId, s.sessionId)),
			);
	}

	const goals = await exec
		.select({
			goalId: syncReadingGoals.goalId,
			startWord: syncReadingGoals.startWord,
			planStartWord: syncReadingGoals.planStartWord,
		})
		.from(syncReadingGoals)
		.where(
			and(
				eq(syncReadingGoals.userId, userId),
				eq(syncReadingGoals.bookId, bookId),
				eq(syncReadingGoals.deleted, false),
			),
		);
	for (const g of goals) {
		const startWord = shift(g.startWord).position;
		const planStartWord = shift(g.planStartWord).position;
		if (startWord === g.startWord && planStartWord === g.planStartWord) continue;
		await exec
			.update(syncReadingGoals)
			.set({ startWord, planStartWord })
			.where(and(eq(syncReadingGoals.userId, userId), eq(syncReadingGoals.goalId, g.goalId)));
	}
}

function sameHighlight(a: RangeAnchor, b: RangeAnchor): boolean {
	return (
		a.startWord === b.startWord &&
		a.startCharInWord === b.startCharInWord &&
		a.endWord === b.endWord &&
		a.endCharInWord === b.endCharInWord
	);
}
