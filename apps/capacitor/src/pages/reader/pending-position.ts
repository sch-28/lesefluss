/**
 * Synchronous, durable fallback for the reader's word position.
 *
 * `savePosition` writes the position to SQLite / IndexedDB asynchronously. On a
 * hard teardown (a web tab close / bfcache, or a mobile OS suspend-then-kill)
 * that async write can be abandoned before it commits, rewinding resume to the
 * last throttled / settled save. `localStorage` writes are synchronous and
 * survive teardown, so the reader mirrors each save here as a fallback and
 * reconciles on the next mount.
 *
 * Reconcile rule: a pending entry is preferred only when its timestamp is
 * STRICTLY newer than the book row's `lastRead`, so a committed save or a cloud
 * sync from another device always wins. The entry is consumed (cleared) once
 * read, and `savePosition` clears it as soon as the async DB write commits, so
 * an entry only lingers when the latest write did not land. Keyed per book, so
 * one book's fallback never bleeds into another.
 */

import { FIRST_CONTENT_REV } from "@lesefluss/core";
import { errorMessage, reportEvent } from "../../services/telemetry";

const PREFIX = "lesefluss:pending-pos:";

/** `rev` is the content revision whose words `word` counts. */
export type PendingPosition = { word: number; at: number; rev: number };

/** Storage key for a book's pending position. Exposed for e2e assertions. */
export function pendingPositionKey(bookId: string): string {
	return `${PREFIX}${bookId}`;
}

export function writePendingPosition(bookId: string, word: number, at: number, rev: number): void {
	try {
		localStorage.setItem(pendingPositionKey(bookId), JSON.stringify({ word, at, rev }));
	} catch (err) {
		// Private mode / quota / disabled storage: durability is best-effort and
		// must never interfere with the real (async) save path. If localStorage is
		// unavailable the durable fallback is silently gone, which is one way
		// resume could break, so surface it as diagnostics.
		reportEvent("localstorage_unavailable", { message: errorMessage(err) });
	}
}

export function readPendingPosition(bookId: string): PendingPosition | null {
	try {
		const raw = localStorage.getItem(pendingPositionKey(bookId));
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<PendingPosition>;
		if (typeof parsed?.word !== "number" || typeof parsed?.at !== "number") return null;
		if (!Number.isFinite(parsed.word) || parsed.word < 0) return null;
		if (!Number.isFinite(parsed.at)) return null;
		// Entries written before revisions existed count words of the first text.
		const rev =
			typeof parsed.rev === "number" && Number.isInteger(parsed.rev)
				? parsed.rev
				: FIRST_CONTENT_REV;
		return { word: parsed.word, at: parsed.at, rev };
	} catch {
		return null;
	}
}

/**
 * Clears the entry a write left, once that write has settled. A later write
 * still in flight has replaced it with its own, which must outlive this one.
 */
export function clearOwnPendingPosition(bookId: string, entry: PendingPosition): void {
	const current = readPendingPosition(bookId);
	if (current?.word === entry.word && current.at === entry.at && current.rev === entry.rev) {
		clearPendingPosition(bookId);
	}
}

export function clearPendingPosition(bookId: string): void {
	try {
		localStorage.removeItem(pendingPositionKey(bookId));
	} catch {
		// ignore
	}
}

/**
 * Decide whether a pending fallback should override the DB-seeded resume word.
 * Returns the recovered word, or null to keep the seeded value.
 *
 * Prefer the pending entry ONLY when it is strictly newer than the row's
 * `lastRead` AND points somewhere different, so a committed save or a cloud sync
 * from another device always wins, and writing the seed back to the fallback can
 * never clobber a real position on the next open. An entry counting words of
 * another revision than the row's text is never a word of it.
 */
export function recoverPendingWord(
	seedWord: number,
	seedLastRead: number,
	seedRev: number,
	pending: PendingPosition | null,
): number | null {
	if (
		pending &&
		pending.rev === seedRev &&
		pending.at > seedLastRead &&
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
		writePendingPosition(bookId, translate(pending.word), pending.at, toRev);
	} else if (pending.rev !== toRev) {
		clearPendingPosition(bookId);
	}
}
