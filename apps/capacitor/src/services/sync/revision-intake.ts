import {
	type BookRevisionMap,
	type EqualRun,
	FIRST_CONTENT_REV,
	revisionContentHash,
	type SyncResponse,
	type SyncResponseBook,
	translateThroughRevisions,
	translatorBetweenRevisions,
	wordPos,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { isBookTextHeld, onBookTextFreed } from "../book-text-holds";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { carryPendingPosition } from "../pending-position";
import { queryClient } from "../query-client";
import { reportEvent } from "../telemetry";
import { alignOffThread } from "./align-off-thread";
import {
	forgetLocalRevision,
	isLocalRevisionUnderway,
	localRevisions,
	markLocalRevisionReady,
	markLocalRevisionRefused,
	unmarkLocalRevisionReady,
} from "./local-revisions";

type OwnRevisionOutcome = "push" | "taken-in" | "hold" | "align";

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
	| "texts-differ"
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
 * Brings every book this device holds at an older revision than the pull's, or
 * as another text of the same revision, onto the pull's text when it carries
 * one and no open reader is counting words in the old text: through the maps
 * that lead there, else through the device's own alignment of the two texts. `canTakeIn` is false where
 * the snapshot is no source of text revisions (a backup).
 */
export async function takeInRevisions(
	data: Pick<SyncResponse, "books" | "withheldBookIds" | "contentBookIds">,
	localBooks: ReadonlyMap<string, Book>,
	canTakeIn: boolean,
): Promise<RevisionIntakeResult> {
	const takenIn: Book[] = [];
	const heldBack = new Set<string>();
	const heldViews = new Map<string, SyncResponseBook>();
	const heldReasons = new Map<string, HeldReason>();
	const ownRevisions: Map<string, OwnRevisionOutcome> = canTakeIn
		? await settleLocalRevisions(data)
		: new Map();
	for (const serverBook of data.books) {
		const own = ownRevisions.get(serverBook.bookId);
		// Not the pull's snapshot: a signed-out revision may have landed while the pull was out.
		const local = own
			? await queries.getBook(serverBook.bookId)
			: localBooks.get(serverBook.bookId);
		if (!local || local.deleted || serverBook.deleted || serverBook.seriesId) continue;
		if (own === "push" || own === "hold" || isLocalRevisionUnderway(local.id)) {
			// The account's anchors count the text this device revised away from; they merge once the revision is pushed.
			heldBack.add(local.id);
			continue;
		}
		if (own === "taken-in") {
			const book = await queries.getBook(local.id);
			if (book) takenIn.push(book);
			continue;
		}
		const serverRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
		const sameRev = serverRev === local.contentRev;
		const otherText = canTakeIn && (await holdsOtherText(serverBook, local));
		if (sameRev && !otherText) continue;
		// A device that revised its text signed out holds none the account's identity steps kept.
		if (!(own === "align" && otherText) && holdsCurrentText(serverBook, local)) {
			// Unadopted, the book merges as is: the server's anchors count the same words.
			const adopted = canTakeIn && (await adoptIdentityRevision(serverBook, local));
			const book = adopted ? await queries.getBook(local.id) : undefined;
			if (book) takenIn.push(book);
			continue;
		}
		let reason: HeldReason | null = "server-older";
		if (canTakeIn && serverRev >= local.contentRev) {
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
	for (const [bookId, own] of ownRevisions) {
		if (own !== "align") continue;
		// Taken in, the account's text and anchors are this device's: the record has done its work.
		if (heldBack.has(bookId)) await markLocalRevisionRefused(bookId);
		else await forgetLocalRevision(bookId);
	}
	if (canTakeIn) reportHeldBack(heldReasons);
	return { takenIn, heldBack, heldViews, heldReasons };
}

/**
 * What each signed-out revision of this device does against the account's
 * book: "push" when the account holds the revision it came from, "taken-in"
 * when the account already holds it as the next one, "hold" while the pull
 * shows nothing to tell. Any other account text wins ("align"): the device
 * takes it in as any other text, and keeps the record until it has.
 */
async function settleLocalRevisions(
	data: Pick<SyncResponse, "books" | "withheldBookIds" | "contentBookIds">,
): Promise<Map<string, OwnRevisionOutcome>> {
	const settled = new Map<string, OwnRevisionOutcome>();
	const serverBooks = new Map(data.books.map((b) => [b.bookId, b]));
	const withheld = new Set(data.withheldBookIds ?? []);
	const accountTexts = data.contentBookIds ? new Set(data.contentBookIds) : null;
	const hold = (bookId: string) => {
		settled.set(bookId, "hold");
		unmarkLocalRevisionReady(bookId);
	};
	for (const [bookId, own] of await localRevisions()) {
		const local = await queries.getBook(bookId);
		const serverBook = serverBooks.get(bookId);
		if (!local || local.deleted || local.contentRev !== own.fromRev) {
			await forgetLocalRevision(bookId);
			continue;
		}
		if (withheld.has(bookId) || isLocalRevisionUnderway(bookId)) {
			hold(bookId);
			continue;
		}
		const serverRev = serverBook?.contentRev ?? FIRST_CONTENT_REV;
		if (!serverBook || serverBook.deleted || serverRev < own.fromRev) {
			// Nothing of the account's counts in the text this device revised away from.
			await forgetLocalRevision(bookId);
			continue;
		}
		if (accountTexts !== null && !accountTexts.has(bookId)) {
			// The book uploads as this device holds it; the account's anchors count a text it no longer has.
			await forgetLocalRevision(bookId);
			hold(bookId);
			continue;
		}
		const serverHash = knownServerTextHash(serverBook);
		if (!serverHash) {
			// No evidence which text the account holds (an older server): wait.
			hold(bookId);
			continue;
		}
		// A record whose text the device no longer holds describes nothing it could push.
		if (own.refused || local.contentHash !== own.toHash) {
			settled.set(bookId, "align");
			continue;
		}
		if (serverRev === own.fromRev && serverHash === own.fromHash) {
			markLocalRevisionReady(bookId);
			settled.set(bookId, "push");
			continue;
		}
		if (serverRev === own.fromRev + 1 && serverHash === own.toHash) {
			const taken = await takeInOwnRevision(bookId, own.fromRev);
			if (taken) await forgetLocalRevision(bookId);
			if (taken === null) hold(bookId);
			else settled.set(bookId, taken ? "taken-in" : "align");
			continue;
		}
		settled.set(bookId, "align");
	}
	return settled;
}

/** Null when the take-in failed. */
async function takeInOwnRevision(bookId: string, fromRev: number): Promise<boolean | null> {
	const toRev = fromRev + 1;
	try {
		const taken = await queries.takeInIdentityRevision({ bookId, fromRev, toRev });
		if (taken) {
			carryPendingPosition(bookId, fromRev, toRev, (word) => word);
			void queryClient.invalidateQueries({ queryKey: bookKeys.detail(bookId) });
		}
		return taken;
	} catch (err) {
		log.warn("sync", `taking in ${bookId}'s own revision ${toRev} failed:`, err);
		return null;
	}
}

/** Null when the server sent neither the text nor its hash. */
function knownServerTextHash(serverBook: SyncResponseBook): string | null {
	return serverBook.contentHash || serverBook.content != null ? serverTextHash(serverBook) : null;
}

/**
 * Takes in a signed-out revision the server admitted from a push: the device
 * already holds its text and anchors, so only the revision number moves.
 */
export async function takeInPushedLocalRevision(bookId: string, fromRev: number): Promise<boolean> {
	const taken = await takeInOwnRevision(bookId, fromRev);
	// A failed take-in keeps the record: the next pull finds the account at the next revision.
	if (taken !== null) await forgetLocalRevision(bookId);
	return taken === true;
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

/**
 * The server sent a text at the revision this device holds, and it is another
 * one: the device's own was made apart from it (a cloud clear and re-push from
 * elsewhere), so the server's anchors count other words.
 */
async function holdsOtherText(serverBook: SyncResponseBook, local: Book): Promise<boolean> {
	if (serverBook.content == null) return false;
	const localHash = local.contentHash ?? (await localTextOf(local))?.hash;
	return localHash != null && localHash !== serverTextHash(serverBook);
}

function serverTextHash(serverBook: SyncResponseBook): string {
	return (
		serverBook.contentHash ??
		revisionContentHash(serverBook.content ?? "", serverBook.tokenizerVersion)
	);
}

async function localTextOf(local: Book): Promise<{ text: string; hash: string } | null> {
	const content = await queries.getBookContent(local.id);
	if (!content) return null;
	return {
		text: content.content,
		hash: revisionContentHash(content.content, local.tokenizerVersion),
	};
}

type Steps = { maps: (readonly EqualRun[])[]; aligned: boolean };

// An alignment that refused stays refused for the same two texts; a book seconds long to align is not redone every pull.
const refusedAlignments = new Set<string>();

/**
 * The words of the device's text in the server's: the pull's maps when they
 * lead there, else the device's own alignment of the two texts. Null when the
 * texts are too far apart to tell which word is which.
 */
async function stepsTo(serverBook: SyncResponseBook, local: Book): Promise<Steps | null> {
	const maps = validMaps(serverBook, local.contentRev);
	if (maps && maps.length > 0) return { maps: maps.map((m) => m.runs), aligned: false };
	const own = await localTextOf(local);
	if (!own) return null;
	const key = `${local.id}:${local.contentRev}:${own.hash}:${serverBook.contentRev}:${serverTextHash(serverBook)}`;
	if (refusedAlignments.has(key)) return null;
	const aligned = await alignOffThread(
		{ text: own.text, tokenizerVersion: local.tokenizerVersion },
		{ text: serverBook.content ?? "", tokenizerVersion: serverBook.tokenizerVersion ?? 1 },
	);
	if (aligned.ok) return { maps: [aligned.runs], aligned: true };
	refusedAlignments.add(key);
	log(
		"sync",
		`texts of ${local.id} too far apart to align (${aligned.reason}): ${aligned.message}`,
	);
	return null;
}

/** Null once the book holds the server's revision, else why it does not. */
async function takeIn(serverBook: SyncResponseBook, local: Book): Promise<HeldReason | null> {
	const toRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	if (isBookTextHeld(local.id)) return "reader-open";
	if (serverBook.content == null) return "no-content";
	let claimRefused = false;
	try {
		const steps = await stepsTo(serverBook, local);
		if (!steps) return "texts-differ";
		const taken = await queries.takeInBookRevision({
			bookId: local.id,
			fromRev: local.contentRev,
			toRev,
			content: serverBook.content,
			chapters: serverBook.chapters ?? null,
			linkRanges: serverBook.linkRanges ?? null,
			tokenizerVersion: serverBook.tokenizerVersion ?? 1,
			markup: serverBook.markup ?? null,
			maps: steps.maps,
			aligned: steps.aligned,
			claim: () => {
				claimRefused = !claimBookText(local.id);
				// Now, while the hold is still taken: it may end during the rollback.
				if (claimRefused) awaitingRelease.add(local.id);
				return !claimRefused;
			},
		});
		if (!taken) return claimRefused ? "reader-open" : "intake-refused";
		const translate = steps.maps.map((runs) => ({ runs: [...runs] }));
		carryPendingPosition(
			local.id,
			local.contentRev,
			toRev,
			(word) => translateThroughRevisions(translate, word).position,
		);
		void queryClient.invalidateQueries({ queryKey: bookKeys.detail(local.id) });
		return null;
	} catch (err) {
		log.warn("sync", `taking in revision ${toRev} of ${local.id} failed:`, err);
		return "intake-failed";
	}
}

/**
 * Takes the server's revision of a text this device already holds, with its
 * markup. A reader open on the book keeps counting the same words, so it does
 * not hold the intake back; it shows the new markup once it reopens.
 */
async function adoptIdentityRevision(serverBook: SyncResponseBook, local: Book): Promise<boolean> {
	const toRev = serverBook.contentRev ?? FIRST_CONTENT_REV;
	try {
		const adopted = await queries.takeInIdentityRevision({
			bookId: local.id,
			fromRev: local.contentRev,
			toRev,
			markup: serverBook.markup ?? null,
			// A Contents too large to sync arrives as null: the device keeps its own then.
			...(serverBook.chapters != null && { chapters: serverBook.chapters }),
		});
		if (adopted) {
			carryPendingPosition(local.id, local.contentRev, toRev, (word) => word);
			void queryClient.invalidateQueries({ queryKey: bookKeys.detail(local.id) });
		}
		return adopted;
	} catch (err) {
		log.warn("sync", `taking in identity revision ${toRev} of ${local.id} failed:`, err);
		return false;
	}
}

/**
 * The reader's route prefetches a book's text before the reader mounts and
 * holds it, so a free book may still have the old text cached: dropped here,
 * a reader opening from now on reads the new text once the intake commits.
 * A query a screen still shows stays, refetched once the intake commits:
 * removed, its screen would keep the old data with nothing to refresh it.
 */
export function claimBookText(bookId: string): boolean {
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
