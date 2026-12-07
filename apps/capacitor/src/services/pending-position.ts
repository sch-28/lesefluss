/**
 * Synchronous, durable fallback for the reader's word position.
 *
 * `savePosition` writes the position to SQLite / IndexedDB asynchronously. On a
 * hard teardown (a web tab close / bfcache, or a mobile OS suspend-then-kill)
 * that async write can be abandoned before it commits, rewinding resume to the
 * last throttled / settled save. `localStorage` writes are synchronous and
 * survive teardown, so the reader mirrors each save here as a fallback; the
 * next start writes a newer entry to the DB (reconcile-positions), the next
 * mount recovers one that start could not write.
 *
 * Reconcile rule (`isPendingNewer`): a pending entry is preferred only when it
 * is STRICTLY newer than the book row, so a committed save or a cloud sync from
 * another device always wins. The entry is consumed (cleared) once
 * read, and `savePosition` clears it as soon as the async DB write commits, so
 * an entry only lingers when the latest write did not land. Keyed per book, so
 * one book's fallback never bleeds into another.
 *
 * On Android each entry is also committed to a native mirror, since the
 * WebView flushes localStorage lazily and loses it with a killed process; the
 * mirror only ever feeds back into these entries at start.
 */

import { FIRST_CONTENT_REV } from "@lesefluss/core";
import { revisionsWithSameText } from "./db/same-text-revisions";
import { clearMirroredPosition, mirrorPosition, readMirroredPositions } from "./position-mirror";
import { errorMessage, reportEvent } from "./telemetry";

const PREFIX = "lesefluss:pending-pos:";

/**
 * `rev` is the content revision whose words `word` counts; `stamp` the position
 * revision the save gave it when the reader was there, absent from entries
 * written before it existed.
 */
export type PendingPosition = { word: number; at: number; rev: number; stamp?: number };

/** Storage key for a book's pending position. Exposed for e2e assertions. */
export function pendingPositionKey(bookId: string): string {
	return `${PREFIX}${bookId}`;
}

export function writePendingPosition(
	bookId: string,
	word: number,
	at: number,
	rev: number,
	stamp?: number,
): void {
	// A reader that has not seen an identity revision yet still counts its words: the entry
	// names the newest such revision, so it matches the row after a restart forgot the step.
	const latest = latestSameTextRevision(bookId, rev);
	mirrorPosition(bookId, { word, at, rev: latest, ...(stamp !== undefined && { stamp }) });
	storePendingPosition(bookId, { word, at, rev: latest, stamp });
}

function latestSameTextRevision(bookId: string, rev: number): number {
	return revisionsWithSameText(bookId, rev).at(-1) ?? rev;
}

function storePendingPosition(bookId: string, entry: PendingPosition): void {
	try {
		localStorage.setItem(pendingPositionKey(bookId), JSON.stringify(entry));
	} catch (err) {
		// Private mode / quota / disabled storage: durability is best-effort and
		// must never interfere with the real (async) save path. If localStorage is
		// unavailable the durable fallback is silently gone, which is one way
		// resume could break, so surface it as diagnostics.
		reportEvent("localstorage_unavailable", { message: errorMessage(err) });
	}
}

function parsePendingPosition(value: unknown): PendingPosition | null {
	const parsed = value as Partial<PendingPosition> | null;
	if (typeof parsed?.word !== "number" || typeof parsed?.at !== "number") return null;
	if (!Number.isInteger(parsed.word) || parsed.word < 0) return null;
	if (!Number.isFinite(parsed.at)) return null;
	// Entries written before revisions existed count words of the first text.
	const rev =
		typeof parsed.rev === "number" && Number.isInteger(parsed.rev) ? parsed.rev : FIRST_CONTENT_REV;
	const stamp =
		typeof parsed.stamp === "number" && Number.isFinite(parsed.stamp) ? parsed.stamp : undefined;
	return { word: parsed.word, at: parsed.at, rev, ...(stamp !== undefined && { stamp }) };
}

export function readPendingPosition(bookId: string): PendingPosition | null {
	try {
		const raw = localStorage.getItem(pendingPositionKey(bookId));
		return raw ? parsePendingPosition(JSON.parse(raw)) : null;
	} catch {
		return null;
	}
}

/**
 * Before any reader opens: a native copy read later than the entry here (or
 * with none here) becomes the entry, for the reader's usual check against the row.
 */
export async function restoreMirroredPositions(): Promise<void> {
	const mirrored = await readMirroredPositions();
	for (const [bookId, value] of Object.entries(mirrored)) {
		const entry = parsePendingPosition(value);
		if (!entry) continue;
		const current = readPendingPosition(bookId);
		if (!current || entry.at > current.at) storePendingPosition(bookId, entry);
	}
}

/** A reset wipes the book rows; the native copies must go with them or the next start brings them back. */
export async function forgetMirroredPositions(): Promise<void> {
	for (const bookId of Object.keys(await readMirroredPositions())) clearMirroredPosition(bookId);
}

/**
 * Clears the entry a write left, once that write has settled. A later write
 * still in flight has replaced it with its own, which must outlive this one.
 */
export function clearOwnPendingPosition(bookId: string, entry: PendingPosition): void {
	const current = readPendingPosition(bookId);
	// The native copy may be newer: the voice keeps one while the WebView is frozen.
	clearMirroredPosition(bookId, entry.at);
	if (
		current?.word === entry.word &&
		current.at === entry.at &&
		current.rev === latestSameTextRevision(bookId, entry.rev)
	) {
		removePendingPosition(bookId);
	}
}

export function clearPendingPosition(bookId: string): void {
	clearMirroredPosition(bookId);
	removePendingPosition(bookId);
}

function removePendingPosition(bookId: string): void {
	try {
		localStorage.removeItem(pendingPositionKey(bookId));
	} catch {
		// ignore
	}
}

/** The books with an entry here; throws when localStorage cannot be read. */
export function pendingPositionBookIds(): string[] {
	const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
	return keys.flatMap((key) => (key?.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : []));
}

/** Moves the position revisions of every pending entry, as `shiftBookStamps` does the rows'. */
export function shiftPendingStamps(offsetMs: number): void {
	try {
		for (const bookId of pendingPositionBookIds()) {
			const pending = readPendingPosition(bookId);
			if (pending?.stamp === undefined) continue;
			const stamp = Math.max(pending.stamp + offsetMs, 0);
			writePendingPosition(bookId, pending.word, pending.at, pending.rev, stamp);
		}
	} catch (err) {
		reportEvent("localstorage_unavailable", { message: errorMessage(err) });
	}
}

export type PositionClock = { updatedAt: number; lastRead: number | null };

/**
 * An entry with a position revision is newer only above the row's revision, so
 * a write that stamps lastRead alone (the sync backfill) never hides it; one
 * written before revisions existed falls back to its reading time.
 */
export function isPendingNewer(entry: PendingPosition, row: PositionClock): boolean {
	return entry.stamp !== undefined ? entry.stamp > row.updatedAt : entry.at > (row.lastRead ?? 0);
}

/**
 * Decide whether a pending fallback should override the DB-seeded resume word.
 * Returns the recovered word, or null to keep the seeded value.
 *
 * Prefer the pending entry ONLY when it is newer than the row (`isPendingNewer`)
 * AND points somewhere different, so a committed save or a cloud sync from
 * another device always wins, and writing the seed back to the fallback can
 * never clobber a real position on the next open. An entry counting words of
 * another revision than the row's text, or past its last word, is never a word
 * of it: the row's own word stays. A `wordCount` of 0 is not known yet.
 */
export function recoverPendingWord(
	seedWord: number,
	seed: PositionClock,
	seedRev: number,
	wordCount: number,
	pending: PendingPosition | null,
): number | null {
	if (
		pending &&
		pending.rev === seedRev &&
		(wordCount === 0 || pending.word < wordCount) &&
		isPendingNewer(pending, seed) &&
		pending.word !== seedWord
	) {
		return pending.word;
	}
	return null;
}

/**
 * After a revision intake from `fromRev` to `toRev`: an entry of `fromRev` is
 * carried onto the new text, one of any other text dropped. `fromRev` may
 * equal `toRev` when another text of the same number replaced the device's.
 */
export function carryPendingPosition(
	bookId: string,
	fromRev: number,
	toRev: number,
	translate: (word: number) => number,
): void {
	const pending = readPendingPosition(bookId);
	if (!pending) return;
	if (pending.rev === fromRev) {
		writePendingPosition(bookId, translate(pending.word), pending.at, toRev, pending.stamp);
	} else if (pending.rev !== toRev) {
		clearPendingPosition(bookId);
	}
}
