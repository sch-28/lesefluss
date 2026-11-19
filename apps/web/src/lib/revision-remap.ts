import {
	type EqualRun,
	FIRST_CONTENT_REV,
	type SyncBook,
	type SyncBookmark,
	type SyncHighlight,
	type SyncReadingGoal,
	type SyncReadingSession,
	type TranslatedPosition,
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
};

export type Shift = (position: number) => TranslatedPosition;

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
 * the identity: an anchor left where it was beats one dropped.
 */
export function shiftBetween(maps: OriginMaps | undefined, fromRev: number, toRev: number): Shift {
	if (fromRev === toRev || !maps) return exactly;
	return translatorBetweenRevisions(maps, fromRev, toRev) ?? exactly;
}

type RowRevision = BookOrigin & { bookId: string; contentRev: number };

/**
 * Carries a push onto the revisions its books are stored at, in the push's
 * transaction, between `recordRevisions` and the upserts:
 *
 * - a book whose content this push raises to a later revision has the
 *   account's stored anchors remapped to it first;
 * - anchors the push itself carries are in the revision the client holds (the
 *   first, for a client that does not declare revisions) and are translated
 *   to the revision the row holds once the push has landed.
 *
 * Neither moves an `updated_at`: a remap is no edit, and on `sync_books` that
 * stamp is the position's own revision. Anchors that snap out of deleted text
 * come back flagged.
 */
export async function anchorsAtRowRevisions(
	exec: DbExecutor,
	userId: string,
	push: PushedAnchors,
	claimedBooks: SyncBook[],
	revisionsCapable: boolean,
): Promise<AnchorsAtRowRevisions> {
	const raising = push.books.filter(
		(b) =>
			b.content != null &&
			!b.deleted &&
			!b.seriesId &&
			(b.contentRev ?? FIRST_CONTENT_REV) > FIRST_CONTENT_REV,
	);
	const claimed = new Map<string, SyncBook>();
	if (revisionsCapable) {
		for (const b of claimedBooks) if (!claimed.has(b.bookId)) claimed.set(b.bookId, b);
	}
	const clientRevOf = (bookId: string, rowRev: number) =>
		revisionsCapable
			? (claimed.get(bookId)?.contentRev ?? (claimed.has(bookId) ? FIRST_CONTENT_REV : rowRev))
			: FIRST_CONTENT_REV;
	const rows = await rowRevisions(exec, userId, [
		...raising.map((b) => b.bookId),
		...[...claimed.values()]
			.filter((b) => (b.contentRev ?? FIRST_CONTENT_REV) > FIRST_CONTENT_REV)
			.map((b) => b.bookId),
	]);
	const bumps = raising.flatMap((book) => {
		const row = rows.get(book.bookId);
		const toRev = book.contentRev ?? FIRST_CONTENT_REV;
		return row && row.contentRev < toRev ? [{ row, toRev }] : [];
	});
	const anchored = new Set([
		...push.books.filter((b) => !b.deleted).map((b) => b.bookId),
		...push.highlights.map((h) => h.bookId),
		...push.readingSessions.map((s) => s.bookId),
		...(push.readingGoals ?? []).map((g) => g.bookId),
		...(push.bookmarks ?? []).map((b) => b.bookId),
	]);
	const toRevOf = new Map(bumps.map((b) => [b.row.bookId, b.toRev]));
	const rowRevAfter = (r: RowRevision) => toRevOf.get(r.bookId) ?? r.contentRev;
	const revised = [...rows.values()].filter(
		(r) =>
			toRevOf.has(r.bookId) ||
			(anchored.has(r.bookId) && clientRevOf(r.bookId, r.contentRev) !== r.contentRev),
	);
	if (revised.length === 0) return unflagged(push);

	const stored = await revisionMapsOf(
		exec,
		revised.map((r) => {
			const revs = [r.contentRev, rowRevAfter(r), clientRevOf(r.bookId, rowRevAfter(r))];
			return { ...r, minRev: Math.min(...revs), maxRev: Math.max(...revs) };
		}),
	);
	/**
	 * A claim above the row's revision whose content did not land (over quota,
	 * not admitted) is translated back through the map that push carried, so its
	 * anchors are stored in the row's revision and not shifted twice later.
	 */
	const mapsOf = (row: RowRevision): OriginMaps | undefined => {
		const maps = stored.get(originKey(row));
		const book = claimed.get(row.bookId);
		const rev = book?.contentRev;
		const pushed = book?.revisionMap;
		if (!pushed || rev === undefined || pushed.fromRev !== rev - 1 || maps?.has(rev)) return maps;
		return new Map([...(maps ?? []), [rev, pushed.runs]]);
	};
	for (const { row, toRev } of bumps) {
		await remapStoredAnchors(
			exec,
			userId,
			row.bookId,
			shiftBetween(stored.get(originKey(row)), row.contentRev, toRev),
		);
	}

	const shifts = new Map<string, Shift>();
	const shiftFor = (bookId: string): Shift => {
		const row = rows.get(bookId);
		if (!row || !revised.includes(row)) return exactly;
		let shift = shifts.get(bookId);
		if (!shift) {
			const toRev = rowRevAfter(row);
			shift = shiftBetween(mapsOf(row), clientRevOf(bookId, toRev), toRev);
			shifts.set(bookId, shift);
		}
		return shift;
	};

	return {
		books: push.books.map((b) => {
			if (b.deleted) return b;
			const wordPosition = shiftFor(b.bookId)(b.wordPosition).position;
			return wordPosition === b.wordPosition ? b : { ...b, wordPosition };
		}),
		highlights: push.highlights.map((h) => ({ ...h, ...shiftedHighlight(shiftFor(h.bookId), h) })),
		readingSessions: push.readingSessions.map((s) => ({
			...s,
			...shiftedSession(shiftFor(s.bookId), s),
		})),
		readingGoals: push.readingGoals?.map((g) => {
			const shift = shiftFor(g.bookId);
			return {
				...g,
				startWord: shift(g.startWord).position,
				planStartWord: shift(g.planStartWord).position,
			};
		}),
		bookmarks: push.bookmarks?.map((b) => {
			const moved = shiftFor(b.bookId)(b.word);
			return { ...b, word: moved.position, anchorSnapped: !moved.exact };
		}),
	};
}

function unflagged(push: PushedAnchors): AnchorsAtRowRevisions {
	return {
		...push,
		highlights: push.highlights.map((h) => ({ ...h, anchorSnapped: false })),
		bookmarks: push.bookmarks?.map((b) => ({ ...b, anchorSnapped: false })),
	};
}

/**
 * The account's rows on a revision past the first, plus the named ones. The
 * first kind is normally empty, so a push without revisions pays one cheap query.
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
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.deleted, false),
				bookIds.length > 0
					? or(gt(syncBooks.contentRev, FIRST_CONTENT_REV), inArray(syncBooks.bookId, bookIds))
					: gt(syncBooks.contentRev, FIRST_CONTENT_REV),
			),
		);
	return new Map(rows.map((r) => [r.bookId, r]));
}

type HighlightAnchor = Pick<
	SyncHighlight,
	"startWord" | "startCharInWord" | "endWord" | "endCharInWord"
>;

/** A snapped end lands on another word, so its character offset becomes the whole word (0). */
function shiftedHighlight(shift: Shift, h: HighlightAnchor): SnapFlagged<HighlightAnchor> {
	const start = shift(h.startWord);
	const end = shift(h.endWord);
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
		const moved = shiftedHighlight(shift, h);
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

function sameHighlight(a: HighlightAnchor, b: HighlightAnchor): boolean {
	return (
		a.startWord === b.startWord &&
		a.startCharInWord === b.startCharInWord &&
		a.endWord === b.endWord &&
		a.endCharInWord === b.endCharInWord
	);
}
