import { FIRST_CONTENT_REV, type SyncResponse, type SyncResponseBook } from "@lesefluss/core";
import { log } from "../../utils/log";
import { isBookTextHeld } from "../book-text-holds";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { queryClient } from "../query-client";

export type RevisionIntakeResult = {
	/** Books now at the server's revision, re-read with their carried anchors. */
	takenIn: Book[];
	/**
	 * Books left at another revision than the server's: their server anchors
	 * count words of a text this device does not hold, so nothing of them merges.
	 */
	heldBack: Set<string>;
};

/**
 * Brings every book this device holds at an older revision than the pull's up
 * to it, when the pull carries the text and the maps that lead there and no
 * open reader is counting words in the old text. `canTakeIn` is false where
 * the snapshot is no source of text revisions (a backup).
 */
export async function takeInRevisions(
	data: Pick<SyncResponse, "books">,
	localBooks: ReadonlyMap<string, Book>,
	canTakeIn: boolean,
): Promise<RevisionIntakeResult> {
	const takenIn: Book[] = [];
	const heldBack = new Set<string>();
	for (const serverBook of data.books) {
		const local = localBooks.get(serverBook.bookId);
		if (!local || local.deleted || serverBook.deleted || serverBook.seriesId) continue;
		const serverRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
		if (serverRev === local.contentRev) continue;
		if (holdsCurrentText(serverBook, local)) continue;
		if (canTakeIn && serverRev > local.contentRev && (await takeIn(serverBook, local))) {
			const book = await queries.getBook(local.id);
			if (book) {
				takenIn.push(book);
				continue;
			}
		}
		heldBack.add(serverBook.bookId);
	}
	return { takenIn, heldBack };
}

/**
 * Only identity revisions lie between the device's revision and the server's:
 * the text is the same, so its anchors count the same words and it keeps its
 * own revision.
 */
function holdsCurrentText(serverBook: SyncResponseBook, local: Book): boolean {
	const serverRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	return (
		serverBook.textRev !== undefined &&
		serverRev > local.contentRev &&
		local.contentRev >= serverBook.textRev
	);
}

async function takeIn(serverBook: SyncResponseBook, local: Book): Promise<boolean> {
	const toRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	const maps = serverBook.revisionMaps;
	if (serverBook.content == null || !maps || isBookTextHeld(local.id)) return false;
	if (maps.length !== toRev - local.contentRev) return false;
	if (maps.some((map, i) => map.fromRev !== local.contentRev + i)) return false;
	try {
		return await queries.takeInBookRevision({
			bookId: local.id,
			fromRev: local.contentRev,
			toRev,
			content: serverBook.content,
			chapters: serverBook.chapters ?? null,
			linkRanges: serverBook.linkRanges ?? null,
			tokenizerVersion: serverBook.tokenizerVersion ?? 1,
			maps: maps.map((m) => m.runs),
			claim: () => claimBookText(local.id),
		});
	} catch (err) {
		log.warn("sync", `taking in revision ${toRev} of ${local.id} failed:`, err);
		return false;
	}
}

/**
 * The reader's route prefetches a book's text before the reader mounts and
 * holds it, so a free book may still have the old text cached: dropped here,
 * a reader opening from now on reads the new text once the intake commits.
 */
function claimBookText(bookId: string): boolean {
	if (isBookTextHeld(bookId)) return false;
	queryClient.removeQueries({ queryKey: bookKeys.detail(bookId) });
	return true;
}

/** The snapshot without what belongs to `bookIds`: entries and every word anchor. */
export function withoutBooks(data: SyncResponse, bookIds: ReadonlySet<string>): SyncResponse {
	if (bookIds.size === 0) return data;
	const kept = <R extends { bookId: string }>(rows: R[]) =>
		rows.filter((r) => !bookIds.has(r.bookId));
	return {
		...data,
		books: kept(data.books),
		highlights: kept(data.highlights),
		readingSessions: kept(data.readingSessions),
		readingGoals: data.readingGoals && kept(data.readingGoals),
		bookmarks: data.bookmarks && kept(data.bookmarks),
	};
}
