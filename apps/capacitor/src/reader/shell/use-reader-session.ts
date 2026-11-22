import type { WordIndex } from "@lesefluss/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createBookImageLoader } from "@/services/blobs";
import { queries } from "@/services/db/queries";
import type { Book, BookContent, BookImage } from "@/services/db/schema";
import { buildBookModel } from "../model/book-model";
import { acquireReaderSession, type ReaderSession, sessionKey } from "./reader-session";
import { usePairedDevice } from "./use-paired-device";

export interface RenderedBookProps {
	book: Book;
	text: string;
	markup: string | null;
	/** The chapters, links and images a book without markup keeps beside its text. */
	content: Pick<BookContent, "chapters" | "linkRanges" | "imageAnchors" | "coverImage">;
	wordIndex: WordIndex;
	/** The stored sizes of the book's images, so a figure holds its own box before it decodes. */
	images: readonly Pick<BookImage, "key" | "width" | "height">[];
	fontFamily: string | undefined;
	isBold: boolean;
}

/** The book's session, held while this component is mounted. */
export function useReaderSession(props: RenderedBookProps): ReaderSession | null {
	const latest = useRef(props);
	latest.current = props;
	const queryClient = useQueryClient();
	const [session, setSession] = useState<ReaderSession | null>(null);
	const { book, text, markup } = props;
	const key = sessionKey(book.id, book.contentRev, text.length, markup?.length ?? 0);

	useEffect(() => {
		const { book, text, markup, content, wordIndex, images } = latest.current;
		const sizes = new Map(images.map((image) => [image.key, image]));
		const imageLoader = createBookImageLoader(book.id);
		const held = acquireReaderSession(key, {
			book,
			model: () =>
				buildBookModel(text, markup, wordIndex, {
					chapters: queries.parseChapters(content.chapters),
					links: queries.parseLinkRanges(content.linkRanges),
					images: queries.parseImageAnchors(content.imageAnchors),
				}),
			loadImage: imageLoader.load,
			imageSize: (image) => sizes.get(image),
			releaseImages: imageLoader.release,
			queryClient,
		});
		setSession(held.session);
		return () => {
			setSession(null);
			held.leave();
		};
	}, [key, queryClient]);

	// A route leave removes the view before passive cleanups run: an open scroll is read while it is still measurable (part 2 §12.2).
	useLayoutEffect(() => () => void session?.controller.flush(), [session]);

	usePairedDevice(session, book.id);

	useEffect(() => {
		session?.considerRow({ wordPosition: book.wordPosition, updatedAt: book.updatedAt });
	}, [session, book.wordPosition, book.updatedAt]);

	return session;
}
