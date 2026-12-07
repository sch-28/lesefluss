import { wordPos } from "@lesefluss/core";
import { queries } from "@/services/db/queries";
import { devicePositionWrite } from "@/services/db/queries/books";
import { exposeDevicePosition } from "./reader";

/** What book-sync-context does for a device ahead: write the row, then notify the reader. */
export function exposeBookDevicePosition(
	bookId: string,
	follow: (word: number, rev: number) => void,
): () => void {
	return exposeDevicePosition(async (word) => {
		const row = await queries.getBook(bookId);
		if (!row) return;
		const write = devicePositionWrite(wordPos(word), Date.now(), row.updatedAt);
		await queries.updateBook(bookId, write);
		follow(word, write.updatedAt);
	});
}
