import { type RefObject, useLayoutEffect, useState } from "react";

const rootFontPx = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize);

/** The root font size in px, kept current through `ref`: an element with a height in rem, which changes with it. */
export function useRemPx(ref: RefObject<HTMLElement | null>): number {
	const [remPx, setRemPx] = useState(rootFontPx);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const measure = () => setRemPx(rootFontPx());
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [ref]);
	return remPx;
}
