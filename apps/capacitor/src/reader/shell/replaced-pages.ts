import { toast } from "@/components/toast";
import { adoptReplacedFile } from "@/services/connectors/replaced-file";
import type { StoragePlace } from "@/services/connectors/streamed-book";
import { getPageMarksByBook } from "@/services/db/queries/page-marks";
import type { PageMarkRow } from "@/services/db/schema";
import { pageCountOf } from "@/services/page-books";
import { formatCount } from "@/utils/format-number";
import type { PagesFile } from "../pages/pages-file";

// Starts while the pages still load, and says why the place may be another.
const NOTE_MS = 6000;

function replacedNote(pageCount: number, marks: readonly PageMarkRow[]) {
	const pages = pageCount === 1 ? "1 page" : `${formatCount(pageCount)} pages`;
	const note = `This book's file changed in your storage. It now has ${pages}.`;
	return marks.length > 0 ? `${note} Your drawings stayed on their page numbers.` : note;
}

/** What a streamed book does once its pages opened: a file replaced in the storage becomes the book's. */
export function takesReplacedFile(
	book: { id: string; wordCount: number },
	place: StoragePlace,
	file: PagesFile,
): Pick<PagesFile, "matched" | "otherPages"> {
	const take = async (pageCount: number) => {
		try {
			const [format, { size }] = await Promise.all([file.format(), file.open()]);
			return await adoptReplacedFile(book.id, place, { pageCount, size, format });
		} catch {
			return null;
		}
	};
	return {
		// The bytes are compared first: a fingerprint is only kept for the file they belong to.
		matched: () => void take(pageCountOf(book)).then(() => file.matched?.()),
		otherPages: async (pageCount) => {
			const taken = await take(pageCount);
			// Said here, not by the opening: the book's new count may have restarted that already.
			if (taken === "pages") {
				const marks = await getPageMarksByBook(book.id).catch(() => []);
				toast.info(replacedNote(pageCount, marks), { duration: NOTE_MS });
			}
			return taken ? "adopted" : "damaged";
		},
	};
}

/** A kept file from before the book took on a replaced one is still the reader's to read. */
export const showsKeptFile = (file: PagesFile): PagesFile => ({
	...file,
	otherPages: async () => "shown",
});
