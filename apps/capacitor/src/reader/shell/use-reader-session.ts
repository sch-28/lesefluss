import type { WordIndex } from "@lesefluss/core";
import { useRef } from "react";
import { createBookImageLoader } from "@/services/blobs";
import { queries } from "@/services/db/queries";
import type { Book, BookContent, BookImage } from "@/services/db/schema";
import { buildBookModel } from "../model/book-model";
import { type ReaderSession, sessionKey } from "./reader-session";
import { useBookRepair } from "./use-book-repair";
import { useHeldSession } from "./use-held-session";
import type { TextKind } from "./view-kind";

export interface RenderedBookProps {
	book: Book;
	text: string;
	markup: string | null;
	/** The chapters, links and images a book without markup keeps beside its text. */
	content: Pick<BookContent, "chapters" | "linkRanges" | "imageAnchors" | "coverImage">;
	wordIndex: WordIndex;
	/** The stored sizes of the book's images, so a figure holds its own box before it decodes; null when they could not be read. */
	images: readonly Pick<BookImage, "key" | "width" | "height">[] | null;
	fontFamily: string | undefined;
	isBold: boolean;
}

/** The text book's session, held while this component is mounted, with what the book's import left out mended. */
export function useReaderSession(props: RenderedBookProps): ReaderSession | null {
	const latest = useRef(props);
	latest.current = props;
	const { book, text, markup } = props;
	const key = sessionKey(book.id, book.contentRev, text.length, markup?.length ?? 0);
	const session = useHeldSession(key, book, (): TextKind => {
		const { book, text, markup, content, wordIndex, images } = latest.current;
		const sizes = new Map((images ?? []).map((image) => [image.key, image]));
		const imageLoader = createBookImageLoader(book.id);
		return {
			model: () =>
				buildBookModel(text, markup, wordIndex, {
					chapters: queries.parseChapters(content.chapters),
					links: queries.parseLinkRanges(content.linkRanges),
					images: queries.parseImageAnchors(content.imageAnchors),
				}),
			loadImage: imageLoader.load,
			imageSize: (image) => sizes.get(image),
			releaseImages: imageLoader.release,
		};
	});
	useBookRepair(session, props);
	return session;
}
