import { useEffect, useMemo } from "react";
import { useHealWordCount } from "@/pages/reader/use-heal-word-count";
import { repairMissingImages } from "@/services/book-upgrade/repair-images";
import { queries } from "@/services/db/queries";
import type { ReaderSession } from "./reader-session";
import type { RenderedBookProps } from "./use-reader-session";

/**
 * What an interrupted import left out, mended on open: the missing image rows
 * from the original file, and a stored word count of 0. Images whose rows land
 * later show in place.
 */
export function useBookRepair(
	session: ReaderSession | null,
	{ book, content, markup, images, wordIndex }: RenderedBookProps,
) {
	useHealWordCount(book.id, book.wordCount, wordIndex.wordCount);
	const keys = useMemo(() => images?.map((image) => image.key) ?? [], [images]);
	const isBookFormat = !!markup;
	const known = images !== null;
	useEffect(() => {
		if (!known) return;
		void repairMissingImages(
			{ id: book.id, filePath: book.filePath, fileFormat: book.fileFormat, source: book.source },
			queries.parseImageAnchors(content.imageAnchors),
			keys,
			isBookFormat,
		);
	}, [
		book.id,
		book.filePath,
		book.fileFormat,
		book.source,
		content.imageAnchors,
		keys,
		isBookFormat,
		known,
	]);
	useEffect(() => {
		session?.renderer.reloadImages(keys);
	}, [session, keys]);
}
