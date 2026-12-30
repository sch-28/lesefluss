import { useCallback } from "react";

/** `scrollWidth` does not count a last child that only covers the end padding. */
function reachesIntoPadding(el: Element) {
	const last = el.lastElementChild;
	if (!last) return false;
	const room =
		el.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(el).paddingRight);
	return last.getBoundingClientRect().right > room + 0.5;
}

/** Whether something in the element's children is wider than its room. */
const isTooWide = (el: Element) =>
	el.scrollWidth > el.clientWidth ||
	reachesIntoPadding(el) ||
	[...el.children].some((child) => child.scrollWidth > child.clientWidth);

/**
 * A ref that sets `data-tight` on the element while its content does not fit its width, at any
 * text size. `content` is what the element shows: a change of it measures again.
 */
export function useTight(content = "") {
	// biome-ignore lint/correctness/useExhaustiveDependencies: new content gives a new ref, which measures again
	return useCallback(
		(el: HTMLElement | null) => {
			if (!el) return;
			const measure = () => {
				el.removeAttribute("data-tight");
				if (isTooWide(el)) el.setAttribute("data-tight", "");
			};
			measure();
			const observer = new ResizeObserver(measure);
			observer.observe(el);
			return () => observer.disconnect();
		},
		[content],
	);
}
