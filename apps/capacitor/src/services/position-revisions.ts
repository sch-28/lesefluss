import { log } from "../utils/log";
import type { PositionRow } from "./db/queries/books";
import { deleteOwnRevision, getOwnRevisions, insertOwnRevision } from "./db/queries/own-revisions";

const OWN_REVISIONS_KEPT = 32;
const ownRevisions = new Map<string, number[]>();

function remember(bookId: string, rev: number): number | undefined {
	const revs = ownRevisions.get(bookId) ?? [];
	revs.push(rev);
	ownRevisions.set(bookId, revs);
	return revs.length > OWN_REVISIONS_KEPT ? revs.shift() : undefined;
}

/**
 * Records a revision this device stamped on a book's position, so the open
 * reader (or the next one: the cache it seeds from can predate it) treats the
 * row as its own rather than as another device's. Stored as well, so a restart
 * does not turn the device's own rows into foreign ones.
 */
export function recordOwnRevision(bookId: string, rev: number): Promise<void> {
	const dropped = remember(bookId, rev);
	return (async () => {
		await insertOwnRevision(bookId, rev);
		if (dropped !== undefined) await deleteOwnRevision(bookId, dropped);
	})().catch((err) => log.error("position", `could not store own revision of ${bookId}`, err));
}

export function isOwnRevision(bookId: string, rev: number): boolean {
	return ownRevisions.get(bookId)?.includes(rev) ?? false;
}

/** Takes the stored revisions in at start, before any reader opens. */
export async function loadOwnRevisions(): Promise<void> {
	const stored = await getOwnRevisions();
	const known = new Map(ownRevisions);
	ownRevisions.clear();
	for (const { bookId, rev } of stored) {
		const dropped = remember(bookId, rev);
		if (dropped !== undefined) await deleteOwnRevision(bookId, dropped);
	}
	for (const [bookId, revs] of known) {
		for (const rev of revs) if (!isOwnRevision(bookId, rev)) remember(bookId, rev);
	}
}

export function _resetOwnRevisionsForTests(): void {
	ownRevisions.clear();
}

type MissedPositionListener = (bookId: string, row: PositionRow) => void;
const missedPositionListeners = new Set<MissedPositionListener>();

/**
 * A pull brought a newer position than the reader had when the pull read the
 * row, but the reader wrote meanwhile, so the merge skipped it. The open reader
 * still has to decide whose position wins.
 */
export function reportMissedPosition(bookId: string, row: PositionRow): void {
	for (const listener of missedPositionListeners) listener(bookId, row);
}

export function onMissedPosition(listener: MissedPositionListener): () => void {
	missedPositionListeners.add(listener);
	return () => missedPositionListeners.delete(listener);
}

type LoweredRevisionListener = (bookId: string, from: number, to: number) => void;
const loweredRevisionListeners = new Set<LoweredRevisionListener>();

/**
 * A push took the server's clamped stamp for a book's position: the row's
 * revision `from`, stamped by a clock running ahead, is now `to`. An open reader
 * still holding `from` has to follow, or it keeps ignoring newer rows below it.
 */
export function reportLoweredRevision(bookId: string, from: number, to: number): void {
	for (const listener of loweredRevisionListeners) listener(bookId, from, to);
}

export function onLoweredRevision(listener: LoweredRevisionListener): () => void {
	loweredRevisionListeners.add(listener);
	return () => loweredRevisionListeners.delete(listener);
}
