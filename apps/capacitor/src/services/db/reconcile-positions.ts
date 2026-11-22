import { wordPos } from "@lesefluss/core";
import { log } from "../../utils/log";
import {
	clearOwnPendingPosition,
	clearPendingPosition,
	type PendingPosition,
	pendingPositionBookIds,
	readPendingPosition,
} from "../pending-position";
import { recordOwnRevision } from "../position-revisions";
import { getBook, writeReaderPosition } from "./queries/books";
import type { Book } from "./schema";

/** Part 2 §12.4: past this the start goes on and the entries left wait for the next one. */
export const RECONCILE_TIMEOUT_MS = 8000;

type Row = Pick<Book, "deleted" | "wordPosition" | "wordCount" | "updatedAt" | "lastRead">;

export type ReconcileOptions = { read?: (bookId: string) => Promise<Row | undefined> };

/**
 * Part 2 §12.4: before any reader opens and before the first sync push, every
 * pending entry (the native mirror's already restored into them) is written if
 * it is newer than its row, then cleared; one the row outranks, or of a book
 * gone, is cleared unwritten. A failed write keeps its entry for the next start.
 */
export async function reconcilePendingPositions({
	read = getBook,
}: ReconcileOptions = {}): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), RECONCILE_TIMEOUT_MS);
	});
	const all = (async () => {
		for (const bookId of pendingPositionBookIds()) {
			const entry = readPendingPosition(bookId);
			if (!entry) continue;
			await reconcileOne(bookId, entry, read).catch((err) =>
				log.warn("position", `start reconcile kept the entry of ${bookId}:`, err),
			);
		}
	})();
	try {
		if ((await Promise.race([all, timeout])) === "timeout") {
			log.warn("position", "start reconcile timed out; the entries left wait for the next start");
		}
	} finally {
		clearTimeout(timer);
	}
}

async function reconcileOne(
	bookId: string,
	entry: PendingPosition,
	read: NonNullable<ReconcileOptions["read"]>,
): Promise<void> {
	const book = await read(bookId);
	if (!book || book.deleted) return clearPendingPosition(bookId);
	// Entries from before position revisions only know when the reader was there.
	const isNewer =
		entry.stamp !== undefined ? entry.stamp > book.updatedAt : entry.at > (book.lastRead ?? 0);
	const isPastEnd = book.wordCount > 0 && entry.word >= book.wordCount;
	if (isNewer && !isPastEnd && entry.word !== book.wordPosition) {
		const result = await writeReaderPosition(bookId, {
			wordPosition: wordPos(entry.word),
			lastRead: entry.at,
			baseRev: entry.stamp !== undefined ? entry.stamp - 1 : book.updatedAt,
			contentRev: entry.rev,
			stamp: entry.stamp,
		});
		if (result.isWritten) await recordOwnRevision(bookId, result.stamp);
	}
	// Written, outranked by the row, or of another text: the row is the position now.
	clearOwnPendingPosition(bookId, entry);
}
