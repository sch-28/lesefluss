import type { ReaderFlagBook, ReaderKind } from "@lesefluss/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { bookKeys } from "./db/hooks/query-keys";
import { queries } from "./db/queries";
import { isPageBook } from "./page-books";
import { flushOpenPositions } from "./position-flush";
import {
	formatVersionOf,
	needsBook,
	needsFormatVersion,
	noteShownReader,
	readerChoice,
	readerFor,
	useReaderChoice,
	useReaderFlagsVersion,
} from "./reader-flags";
import { useNewReaderOn } from "./reader-labs";

const SWITCH_FLUSH_MS = 3000;

/**
 * The reader that shows book `id`, null until it is known. A switch while a
 * reader is open first lands that reader's position and reloads the book row,
 * so the other reader opens at the same word, never at the row it was given.
 */
export function useBookReader(id: string): ReaderKind | null {
	const queryClient = useQueryClient();
	const isLabsOn = useNewReaderOn();
	const flags = useReaderFlagsVersion();
	useReaderChoice(id);
	const matches = isLabsOn && readerChoice(id) === null && needsBook(flags);
	const byVersion = matches && needsFormatVersion(flags);
	// Always read: a page book opens in the new reader whatever Labs, the choice or the flags say.
	const book = useQuery({
		queryKey: bookKeys.detail(id),
		queryFn: () => queries.getBook(id),
	});
	const content = useQuery({
		queryKey: bookKeys.content(id),
		queryFn: () => queries.getBookContent(id),
		enabled: byVersion,
	});
	const isLoaded = book.status !== "pending" && (!byVersion || content.status !== "pending");
	const flagBook: ReaderFlagBook | null =
		matches && isLoaded
			? {
					contentHash: book.data?.contentHash ?? null,
					originKey: book.data?.originKey ?? null,
					formatVersion: formatVersionOf(content.data?.markup),
				}
			: null;
	const wanted =
		book.status === "pending"
			? null
			: book.data && isPageBook(book.data)
				? "new"
				: readerFor(id, flagBook, isLabsOn);
	const [held, setHeld] = useState({ id, kind: wanted });
	// Another book (a serial's next chapter) has no open reader to land first.
	const shown = held.id === id ? held.kind : wanted;

	useEffect(() => {
		if (wanted === null || (wanted === shown && held.id === id)) return;
		if (shown === null || held.id !== id) return setHeld({ id, kind: wanted });
		let isLive = true;
		void flushOpenPositions(SWITCH_FLUSH_MS)
			// exact: the row's key prefixes the content and word index, whose reload takes seconds.
			.then(() => queryClient.invalidateQueries({ queryKey: bookKeys.detail(id), exact: true }))
			.then(() => {
				if (isLive) setHeld({ id, kind: wanted });
			});
		return () => {
			isLive = false;
		};
	}, [wanted, shown, held.id, id, queryClient]);

	useEffect(() => {
		noteShownReader(id, shown);
		return () => noteShownReader(id, null);
	}, [id, shown]);
	return shown;
}
