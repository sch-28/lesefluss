import { type RefObject, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useBackHandler } from "@/hooks/use-back-handler";
import { usePageHighlights } from "./page-highlights";
import { PageSelectionBar } from "./page-selection-bar";
import type { PageText } from "./page-text";
import { type PageSelection, wordAt, wordNear } from "./page-text-layer";
import type { Point } from "./page-zoom";
import { PagesFreeContext } from "./pages-free";

/** What the page's pointers do with its words: begin a selection on one, drag its end, let go, close it. */
export type PageSelectInput = {
	isOpen(): boolean;
	isOnWord(at: Point): boolean;
	/** Selects the word under `at`; false off every word. */
	begin(at: Point): boolean;
	extend(at: Point): void;
	settle(): void;
	close(): void;
};

/**
 * A view's selection of a page's words, there only for a book with page text and while the pages
 * are free. `bar` is its toolbar and handles; a tapped highlight opens as one.
 */
export function usePageSelect(
	text: PageText | null,
	host: RefObject<HTMLElement | null>,
	/** A pin being placed or the pages drawn on: the words select nothing. */
	isBusy: boolean,
) {
	const isOff = !useContext(PagesFreeContext) || isBusy;
	const [selection, setSelection] = useState<PageSelection | null>(null);
	const current = useRef(selection);
	// Each new selection gets a new bar: what the last one saved is not this one's.
	const [made, setMade] = useState(0);
	const set = (next: PageSelection | null, isNew = false) => {
		current.current = next;
		setSelection(next);
		if (isNew) setMade((n) => n + 1);
	};
	const setRef = useRef(set);
	setRef.current = set;
	const input = useMemo<PageSelectInput | null>(() => {
		if (!text || isOff) return null;
		const select = (next: PageSelection | null, isNew = false) => setRef.current(next, isNew);
		return {
			isOpen: () => current.current !== null,
			isOnWord: (at) => wordAt(host.current, text, at) !== null,
			begin(at) {
				const hit = wordAt(host.current, text, at);
				if (hit) select({ page: hit.page, anchor: hit.word, focus: hit.word, moving: true }, true);
				return hit !== null;
			},
			extend(at) {
				const shown = current.current;
				if (!shown) return;
				const word = wordNear(host.current, text, shown.page, at);
				if (word !== null && word !== shown.focus) select({ ...shown, focus: word });
			},
			settle() {
				if (current.current?.moving) select({ ...current.current, moving: false });
			},
			close: () => select(null),
		};
	}, [text, isOff, host]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: new page text (the book's words loaded) a pin to place, drawing or an open sheet ends the selection
	useEffect(() => () => setRef.current(null), [input]);
	useBackHandler(selection !== null, () => setRef.current(null));
	const bar =
		selection && text && input ? (
			<PageSelectionBar
				key={made}
				text={text}
				host={host}
				selection={selection}
				onChange={set}
				onClose={input.close}
			/>
		) : null;
	const highlights = usePageHighlights(text, host, input && ((next) => set(next, true)));
	return { selection, input, bar, highlights };
}
