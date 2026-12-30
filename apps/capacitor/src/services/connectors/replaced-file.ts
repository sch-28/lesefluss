import { bookKeys, isBookPayloadKey } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import { adoptReplacedPageFile, type ReplacedFile, type SeenFile } from "../db/queries/page-books";
import type { Book } from "../db/schema";
import { pageCountOf } from "../page-books";
import { flushOpenPositions } from "../position-flush";
import { recordOwnRevision } from "../position-revisions";
import { queryClient } from "../query-client";
import { scheduleSyncPush } from "../sync";
import { forgetStage } from "./staged-cache";
import { prioritiseFingerprints } from "./storage-fingerprint-queue";
import { knownFormatOf, type StoragePlace } from "./streamed-book";

const FLUSH_MS = 1000;

/**
 * The one way a page book takes on a file that replaced its own in the user's
 * storage, whether the reader opened it or a watched folder's check found it.
 * Sessions, bookmarks and drawings stay. Null when the file cannot
 * be the book's.
 */
export async function adoptReplacedFile(
	bookId: string,
	{ connectorId, path }: StoragePlace,
	file: SeenFile & { format: string },
): Promise<ReplacedFile["kind"] | null> {
	const book = await getBook(bookId);
	const known = book && knownFormatOf(book);
	if (!book || (known && known !== file.format)) return null;
	// A page turned and not saved yet is kept, not outranked.
	if (pageCountOf(book) !== file.pageCount) await flushOpenPositions(FLUSH_MS);
	const adopted = await adoptReplacedPageFile(bookId, file);
	if (!adopted) return null;
	if (adopted.kind === "same") {
		const shown = queryClient.getQueryData<Book>(bookKeys.detail(bookId));
		// The reader still holds the row from before the book took the file on.
		if (shown && shown.wordCount !== book.wordCount)
			void queryClient.invalidateQueries({ queryKey: bookKeys.detail(bookId), exact: true });
		return "same";
	}
	if (adopted.kind === "pages") await recordOwnRevision(bookId, adopted.revision);
	forgetStage(connectorId, path);
	void queryClient.invalidateQueries({
		queryKey: bookKeys.all,
		predicate: (q) => !isBookPayloadKey(q.queryKey),
	});
	if (adopted.kind === "pages") scheduleSyncPush();
	if (!book.isCopy) await prioritiseFingerprints([bookId]).catch(() => {});
	return adopted.kind;
}
