import { type MouseEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { PageSelectionBar } from "./page-selection-bar";
import type { PageText } from "./page-text";
import { type PageSelection, wordAt, wordNear } from "./page-text-layer";

type Point = { x: number; y: number };

/** What the page's pointers do with its words: begin a selection on one, drag its end, close it. */
export type PageSelectInput = {
	isOpen(): boolean;
	isOnWord(at: Point): boolean;
	/** Selects the word under `at`; false off every word. */
	begin(at: Point): boolean;
	extend(at: Point): void;
	close(): void;
};

/** A long press is the page's own: the system's menu for it would cover the selection. */
export function dropTouchMenu(event: MouseEvent<HTMLElement>) {
	if ((event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType !== "mouse")
		event.preventDefault();
}

/**
 * A view's selection of a page's words, there only for a book with page text and while no
 * comment is being placed (one pointer mode at a time). `bar` is its toolbar and handles.
 */
export function usePageSelect(
	text: PageText | null,
	host: RefObject<HTMLElement | null>,
	isPlacingPin: boolean,
) {
	const [selection, setSelection] = useState<PageSelection | null>(null);
	const current = useRef(selection);
	const set = (next: PageSelection | null) => {
		current.current = next;
		setSelection(next);
	};
	const setRef = useRef(set);
	setRef.current = set;
	const input = useMemo<PageSelectInput | null>(() => {
		if (!text || isPlacingPin) return null;
		const select = (next: PageSelection | null) => setRef.current(next);
		return {
			isOpen: () => current.current !== null,
			isOnWord: (at) => wordAt(host.current, text, at) !== null,
			begin(at) {
				const hit = wordAt(host.current, text, at);
				if (hit) select({ page: hit.page, anchor: hit.word, focus: hit.word });
				return hit !== null;
			},
			extend(at) {
				const shown = current.current;
				if (!shown) return;
				const word = wordNear(host.current, text, shown.page, at);
				if (word !== null && word !== shown.focus) select({ ...shown, focus: word });
			},
			close: () => select(null),
		};
	}, [text, isPlacingPin, host]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: new page text (the book's words loaded) or a pin to place ends the selection
	useEffect(() => () => setRef.current(null), [input]);
	const bar =
		selection && text && input ? (
			<PageSelectionBar
				text={text}
				host={host}
				selection={selection}
				onChange={set}
				onClose={input.close}
			/>
		) : null;
	return { selection, input, bar };
}
