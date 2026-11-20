import {
	type BookRevisionMap,
	FIRST_CONTENT_REV,
	type SyncResponse,
	type SyncResponseBook,
	translateThroughRevisions,
	translatorBetweenRevisions,
	wordPos,
} from "@lesefluss/core";
import { carryPendingPosition } from "../../pages/reader/pending-position";
import { log } from "../../utils/log";
import { isBookTextHeld, onBookTextFreed } from "../book-text-holds";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { queryClient } from "../query-client";
import { reportEvent } from "../telemetry";

export type RevisionIntakeResult = {
	/** Books now at the server's revision, re-read with their carried anchors. */
	takenIn: Book[];
	/**
	 * Books left at another revision than the server's: their server anchors
	 * count words of a text this device does not hold, so nothing of them merges.
	 */
	heldBack: Set<string>;
	/**
	 * What of a held-back book still merges: its row with the server's position
	 * counted back into the text this device holds, so a newer position from
	 * another device arrives while a reader keeps the old text open.
	 */
	heldViews: Map<string, SyncResponseBook>;
	/** Why each book in `heldBack` stayed, where the snapshot is a source of revisions. */
	heldReasons: Map<string, HeldReason>;
};

export type HeldReason =
	| "reader-open"
	| "server-older"
	| "no-content"
	| "map-chain"
	| "intake-refused"
	| "intake-failed";

// An open reader holds a book back by design; one still held after this many pulls is reported too.
const READER_HOLD_REPORT_AFTER = 3;
const readerHeldPulls = new Map<string, number>();
// The event budget is shared by every type, so a book stuck for good reports once per launch.
const reported = new Set<string>();

const awaitingRelease = new Set<string>();

/**
 * `pull` runs once the last hold on a book held back for an open reader ends,
 * so the revision it waited for is taken in then and not on some later sync.
 */
export function pullWhenHeldBookFreed(pull: () => void): () => void {
	return onBookTextFreed((bookId) => {
		if (awaitingRelease.delete(bookId)) pull();
	});
}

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
	const heldViews = new Map<string, SyncResponseBook>();
	const heldReasons = new Map<string, HeldReason>();
	for (const serverBook of data.books) {
		const local = localBooks.get(serverBook.bookId);
		if (!local || local.deleted || serverBook.deleted || serverBook.seriesId) continue;
		const serverRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
		if (serverRev === local.contentRev) continue;
		if (holdsCurrentText(serverBook, local)) continue;
		let reason: HeldReason | null = "server-older";
		if (canTakeIn && serverRev > local.contentRev) {
			reason = await takeIn(serverBook, local);
			const book = reason === null ? await queries.getBook(local.id) : undefined;
			if (book) {
				takenIn.push(book);
				continue;
			}
		}
		heldBack.add(serverBook.bookId);
		if (!canTakeIn) continue;
		heldReasons.set(serverBook.bookId, reason ?? "intake-refused");
		if (isBookTextHeld(local.id)) awaitingRelease.add(local.id);
		const view = heldView(serverBook, local);
		if (view) heldViews.set(serverBook.bookId, view);
	}
	if (canTakeIn) reportHeldBack(heldReasons);
	return { takenIn, heldBack, heldViews, heldReasons };
}

/** Logs every held-back book, and reports those an open reader does not explain. */
function reportHeldBack(reasons: ReadonlyMap<string, HeldReason>): void {
	for (const id of readerHeldPulls.keys()) {
		if (reasons.get(id) !== "reader-open") readerHeldPulls.delete(id);
	}
	if (reasons.size === 0) return;
	log(
		"sync",
		`pull: left at their revision: ${[...reasons].map(([id, r]) => `${id} (${r})`).join(", ")}`,
	);
	const counts: Partial<Record<HeldReason | "reader-open-long", number>> = {};
	for (const [id, reason] of reasons) {
		if (reason === "reader-open") {
			const pulls = (readerHeldPulls.get(id) ?? 0) + 1;
			readerHeldPulls.set(id, pulls);
			if (pulls < READER_HOLD_REPORT_AFTER) continue;
		}
		const key = reason === "reader-open" ? "reader-open-long" : reason;
		if (reported.has(`${id}:${key}`)) continue;
		reported.add(`${id}:${key}`);
		counts[key] = (counts[key] ?? 0) + 1;
	}
	const named = Object.keys(counts);
	if (named.length === 0) return;
	reportEvent("revision_held_back", { message: named.sort().join(","), extra: counts });
}

/**
 * The server's row as words of the revision `local` holds, or null without the
 * maps back to it. A position that lands on no word of the held text is placed
 * on the nearest one, a revision below the server's, so it never outranks a
 * position this device saves; once taken in, the exact one merges.
 */
function heldView(serverBook: SyncResponseBook, local: Book): SyncResponseBook | null {
	const serverRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	if (serverRev <= local.contentRev) return null;
	const maps = validMaps(serverBook, local.contentRev);
	if (!maps) return null;
	const back = translatorBetweenRevisions(
		new Map(maps.map((m) => [m.fromRev + 1, m.runs])),
		serverRev,
		local.contentRev,
	);
	if (!back) return null;
	const { position, exact } = back(serverBook.wordPosition);
	return {
		...serverBook,
		wordPosition: wordPos(position),
		updatedAt: exact ? serverBook.updatedAt : serverBook.updatedAt - 1,
		wordCount: local.wordCount,
		contentRev: local.contentRev,
		content: undefined,
		chapters: undefined,
		linkRanges: undefined,
		revisionMaps: undefined,
	};
}

/** The pull's maps when they lead step by step from `fromRev` to the server's revision. */
function validMaps(serverBook: SyncResponseBook, fromRev: number): BookRevisionMap[] | null {
	const toRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	const maps = serverBook.revisionMaps;
	if (!maps || maps.length !== toRev - fromRev) return null;
	if (maps.some((map, i) => map.fromRev !== fromRev + i)) return null;
	return maps;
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

/** Null once the book holds the server's revision, else why it does not. */
async function takeIn(serverBook: SyncResponseBook, local: Book): Promise<HeldReason | null> {
	const toRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	const maps = validMaps(serverBook, local.contentRev);
	if (isBookTextHeld(local.id)) return "reader-open";
	if (serverBook.content == null) return "no-content";
	if (!maps) return "map-chain";
	let claimRefused = false;
	try {
		const taken = await queries.takeInBookRevision({
			bookId: local.id,
			fromRev: local.contentRev,
			toRev,
			content: serverBook.content,
			chapters: serverBook.chapters ?? null,
			linkRanges: serverBook.linkRanges ?? null,
			tokenizerVersion: serverBook.tokenizerVersion ?? 1,
			maps: maps.map((m) => m.runs),
			claim: () => {
				claimRefused = !claimBookText(local.id);
				return !claimRefused;
			},
		});
		if (!taken) return claimRefused ? "reader-open" : "intake-refused";
		const steps = maps.map((m) => ({ runs: m.runs }));
		carryPendingPosition(
			local.id,
			local.contentRev,
			toRev,
			(word) => translateThroughRevisions(steps, word).position,
		);
		void queryClient.invalidateQueries({ queryKey: bookKeys.detail(local.id) });
		return null;
	} catch (err) {
		log.warn("sync", `taking in revision ${toRev} of ${local.id} failed:`, err);
		return "intake-failed";
	}
}

/**
 * The reader's route prefetches a book's text before the reader mounts and
 * holds it, so a free book may still have the old text cached: dropped here,
 * a reader opening from now on reads the new text once the intake commits.
 * A query a screen still shows stays, refetched once the intake commits:
 * removed, its screen would keep the old data with nothing to refresh it.
 */
function claimBookText(bookId: string): boolean {
	if (isBookTextHeld(bookId)) return false;
	const cache = queryClient.getQueryCache();
	for (const query of cache.findAll({ queryKey: bookKeys.detail(bookId) })) {
		if (query.getObserversCount() === 0) cache.remove(query);
	}
	return true;
}

/**
 * The snapshot without what belongs to `bookIds`: every word anchor, and the
 * entry itself unless `views` has one in its place.
 */
export function withoutBooks(
	data: SyncResponse,
	bookIds: ReadonlySet<string>,
	views: ReadonlyMap<string, SyncResponseBook> = new Map(),
): SyncResponse {
	if (bookIds.size === 0) return data;
	const kept = <R extends { bookId: string }>(rows: R[]) =>
		rows.filter((r) => !bookIds.has(r.bookId));
	return {
		...data,
		books: data.books.flatMap((b) => {
			if (!bookIds.has(b.bookId)) return [b];
			const view = views.get(b.bookId);
			return view ? [view] : [];
		}),
		highlights: kept(data.highlights),
		readingSessions: kept(data.readingSessions),
		readingGoals: data.readingGoals && kept(data.readingGoals),
		bookmarks: data.bookmarks && kept(data.bookmarks),
	};
}
