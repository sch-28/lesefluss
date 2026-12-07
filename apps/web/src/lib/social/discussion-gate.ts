import { POSITIONS_PER_PAGE } from "@lesefluss/core";
import { and, eq, max, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { buddyRead, buddyReadMember, syncBooks, syncReadingSessions } from "~/db/schema";
import { type PinnedRead, revisionShiftsFor, viewerRevision } from "./pinned-revision";
import { hasBlockEitherWay, isSociallyVisible, loadSocialUsers } from "./relationship";

/**
 * `startWord` is in the read's pinned revision unless `contentRev` names another.
 * A page anchor's `startWord` is its page's first position.
 */
export type GatedAnchor = {
	authorId: string | null;
	startWord: number;
	contentRev?: number;
	isPage?: boolean;
};

export function gatedAnchorOf(c: {
	authorId: string | null;
	startWord: number;
	anchorKind: string;
}): GatedAnchor {
	return { authorId: c.authorId, startWord: c.startWord, isPage: c.anchorKind === "page" };
}

/**
 * `furthestWord` is in the read's pinned revision; `contentRev` is the one the
 * viewer's own copy holds.
 */
export type GateViewer = {
	userId: string;
	furthestWord: number;
	showEverything: boolean;
	contentRev: number;
	read: PinnedRead;
};

/**
 * A saved position is roughly the first word on screen, so an item that starts
 * within about a screen of it is already in view and counts as reached.
 */
export const UNLOCK_LOOKAHEAD_WORDS = 250;

/**
 * Whether the viewer has read far enough for an item: its start is within the
 * lookahead of their furthest position. The viewer's own items and the "show
 * everything" override skip it.
 */
export function isUnlockedFor(viewer: GateViewer, item: GatedAnchor): boolean {
	if (item.authorId === viewer.userId || viewer.showEverything) return true;
	return unlockWordOf(item) <= viewer.furthestWord;
}

/** The furthest position at which the item unlocks; a page item at its own page, with no lookahead. */
export function unlockWordOf(item: GatedAnchor): number {
	return item.isPage ? item.startWord : item.startWord - UNLOCK_LOOKAHEAD_WORDS;
}

/** A tall strip screen of short webtoon pages; a forged `through` unlocks at most this many pages early. */
export const SHOWN_PAGES_PAST_SYNCED = 5;

/**
 * Raises the member's furthest position from what the server knows now: the
 * synced position and the furthest recorded session. Never lowers it, so a
 * jump back or a session wipe keeps what was unlocked. Null when the user is
 * not a current member.
 *
 * `clientRev` is the revision the calling client holds (see `requestClientRev`);
 * left out, the viewer is taken to hold the row's.
 *
 * `shownThroughPage` is the last page a page-book client shows: the second page
 * of a double page, or the last page a webtoon strip has on screen, which the
 * saved position (the first page shown) does not reach. It is heeded at most
 * `SHOWN_PAGES_PAST_SYNCED` pages past the synced progress, so request input
 * can unlock no further than one screen ahead of what the member saved.
 */
export async function refreshFurthestWord(
	exec: DbExecutor,
	buddyReadId: string,
	userId: string,
	clientRev?: number,
	shownThroughPage?: number,
): Promise<GateViewer | null> {
	const [member] = await exec
		.select({
			bookId: buddyReadMember.bookId,
			furthestWord: buddyReadMember.furthestWord,
			showEverything: buddyReadMember.showEverything,
			originUserId: buddyRead.originUserId,
			originBookId: buddyRead.originBookId,
			pinnedRev: buddyRead.contentRev,
		})
		.from(buddyReadMember)
		.innerJoin(buddyRead, eq(buddyRead.id, buddyReadMember.buddyReadId))
		.where(
			and(
				eq(buddyReadMember.buddyReadId, buddyReadId),
				eq(buddyReadMember.userId, userId),
				eq(buddyReadMember.state, "active"),
			),
		);
	if (!member) return null;
	const [position] = await exec
		.select({
			wordPosition: syncBooks.wordPosition,
			contentRev: syncBooks.contentRev,
			positionUnit: syncBooks.positionUnit,
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.bookId, member.bookId),
				eq(syncBooks.deleted, false),
			),
		);
	// A member whose linked book is gone counts as having left (see buddy-reads.ts).
	if (!position) return null;
	const [sessions] = await exec
		.select({ endWord: max(syncReadingSessions.endWord) })
		.from(syncReadingSessions)
		.where(
			and(
				eq(syncReadingSessions.userId, userId),
				eq(syncReadingSessions.bookId, member.bookId),
				eq(syncReadingSessions.deleted, false),
			),
		);
	const read: PinnedRead = {
		originUserId: member.originUserId,
		originBookId: member.originBookId,
		contentRev: member.pinnedRev,
	};
	const shifts = await revisionShiftsFor(exec, read, [position.contentRev]);
	const toPinned = shifts(position.contentRev, read.contentRev);
	const synced = Math.max(
		toPinned(position.wordPosition).position,
		sessions?.endWord == null ? 0 : toPinned(sessions.endWord).position,
	);
	const shown =
		position.positionUnit === "page" && shownThroughPage !== undefined
			? Math.min(
					shownThroughPage,
					Math.floor(synced / POSITIONS_PER_PAGE) + SHOWN_PAGES_PAST_SYNCED,
				) * POSITIONS_PER_PAGE
			: 0;
	const furthestWord = Math.max(member.furthestWord, synced, shown);
	if (furthestWord > member.furthestWord) {
		await exec
			.update(buddyReadMember)
			.set({ furthestWord: sql`GREATEST(${buddyReadMember.furthestWord}, ${furthestWord})` })
			.where(and(eq(buddyReadMember.buddyReadId, buddyReadId), eq(buddyReadMember.userId, userId)));
	}
	return {
		userId,
		furthestWord,
		showEverything: member.showEverything,
		contentRev: viewerRevision(position.contentRev, clientRev),
		read,
	};
}

/** The anchor in the read's pinned revision, as `isUnlockedFor` compares it. */
export async function pinnedAnchor(
	exec: DbExecutor,
	read: PinnedRead,
	anchor: GatedAnchor,
): Promise<GatedAnchor> {
	const rev = anchor.contentRev;
	if (rev === undefined || rev === read.contentRev) return anchor;
	const shifts = await revisionShiftsFor(exec, read, [rev]);
	return {
		authorId: anchor.authorId,
		startWord: shifts(rev, read.contentRev)(anchor.startWord).position,
		isPage: anchor.isPage,
	};
}

/** Matches the discussion list: an author who is banned, has no handle, or is in a block relation with the viewer is invisible. */
export async function canSeeAuthor(
	exec: DbExecutor,
	viewerId: string,
	authorId: string,
	now = new Date(),
): Promise<boolean> {
	if (authorId === viewerId) return true;
	const author = (await loadSocialUsers(exec, [authorId])).get(authorId);
	if (!author || !isSociallyVisible(author, now)) return false;
	return !(await hasBlockEitherWay(exec, viewerId, authorId));
}

/**
 * The single-item gate for anything outside the discussion list (push
 * previews, report checks): an active member who can see the author, and
 * read far enough. Uses only stored positions, never request input.
 */
export async function isVisibleToViewer(
	exec: DbExecutor,
	buddyReadId: string,
	viewerId: string,
	anchor: GatedAnchor,
	now = new Date(),
): Promise<boolean> {
	const viewer = await refreshFurthestWord(exec, buddyReadId, viewerId);
	if (!viewer) return false;
	if (anchor.authorId && !(await canSeeAuthor(exec, viewerId, anchor.authorId, now))) return false;
	return isUnlockedFor(viewer, await pinnedAnchor(exec, viewer.read, anchor));
}
