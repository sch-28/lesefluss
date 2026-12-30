import { useCallback, useLayoutEffect, useRef } from "react";

function scrollerOf(el: HTMLElement): Element {
	for (let at = el.parentElement; at; at = at.parentElement) {
		if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
	}
	return document.scrollingElement ?? document.documentElement;
}

/** More than any scroller is tall, so a scroll is never cut short before the rest is trimmed. */
const AMPLE_ROOM = 10_000;

/**
 * The list of a mix's sounds sits above the chips that fill it. After a chip's tap the scroller
 * moves by what the list grew or shrank, so the chip stays under the pointer: room is added below
 * where the scroller cannot go further down, and the list keeps its height where it cannot go up.
 */
export function useSteadyChips() {
	const mixerRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const last = useRef<{ rows: number; height: number } | null>(null);
	const isHeld = useRef(false);

	useLayoutEffect(() => {
		const mixer = mixerRef.current;
		const list = listRef.current;
		const content = list?.firstElementChild;
		if (!mixer || !list || !(content instanceof HTMLElement)) return;
		const rows = content.offsetHeight;
		const before = last.current;
		if (!before || !isHeld.current) {
			list.style.minHeight = "";
			mixer.style.paddingBottom = "";
			last.current = { rows, height: rows };
			return;
		}
		if (before.rows === rows) return;
		const scroller = scrollerOf(mixer);
		const height = Math.max(rows, before.height - scroller.scrollTop);
		mixer.style.paddingBottom = `${AMPLE_ROOM}px`;
		list.style.minHeight = `${height}px`;
		scroller.scrollTop += height - before.height;
		const unused = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
		const room = AMPLE_ROOM - unused;
		mixer.style.paddingBottom = room > 0 ? `calc(0.5rem + ${room}px)` : "";
		last.current = { rows, height };
	});

	return {
		mixerRef,
		listRef,
		/** From a chip's tap on, also while its sound loads and may be taken out again. */
		hold: useCallback(() => {
			isHeld.current = true;
		}, []),
		release: () => {
			isHeld.current = false;
		},
	};
}
