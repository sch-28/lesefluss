import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Book } from "@/services/db/schema";
import { holdPositionCounts } from "./held-counts";
import { acquireReaderSession, type ReaderSession } from "./reader-session";
import { usePairedDevice } from "./use-paired-device";
import type { ViewKind } from "./view-kind";

/** The book's session under `key`, held while this component is mounted; `kindOf` runs when it is acquired. */
export function useHeldSession<K extends ViewKind>(
	key: string,
	book: Book,
	kindOf: () => K,
): ReaderSession<K> | null {
	const latest = useRef({ book, kindOf });
	latest.current = { book, kindOf };
	const queryClient = useQueryClient();
	const [session, setSession] = useState<ReaderSession<K> | null>(null);

	useEffect(() => {
		const { book, kindOf } = latest.current;
		const held = acquireReaderSession<K>(key, { ...kindOf(), book, queryClient });
		const stopCounting = holdPositionCounts(held.session);
		setSession(held.session);
		return () => {
			setSession(null);
			held.leave();
			stopCounting();
		};
	}, [key, queryClient]);

	// A route leave removes the view before passive cleanups run: an open scroll is read while it is still measurable (part 2 §12.2).
	useLayoutEffect(() => () => void session?.controller.flush(), [session]);

	// A paired device reads word positions; a page book's positions are pages.
	usePairedDevice(session && "renderer" in session ? session : null, book.id);

	useEffect(() => {
		session?.considerRow({ wordPosition: book.wordPosition, updatedAt: book.updatedAt });
	}, [session, book.wordPosition, book.updatedAt]);

	return session;
}
