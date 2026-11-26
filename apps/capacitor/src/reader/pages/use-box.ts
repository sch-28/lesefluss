import { type RefObject, useLayoutEffect, useState } from "react";
import type { PageSize } from "./page-renderer";

/** The view's inner box in CSS px, the padding off; null until laid out. */
export function useBox(ref: RefObject<HTMLElement | null>) {
	const [box, setBox] = useState<PageSize | null>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const read = () => {
			const style = getComputedStyle(el);
			const px = (value: string) => Number.parseFloat(value) || 0;
			const width = el.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
			const height = el.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
			setBox((was) =>
				was && was.width === width && was.height === height ? was : { width, height },
			);
		};
		read();
		const observer = new ResizeObserver(read);
		observer.observe(el);
		return () => observer.disconnect();
	}, [ref]);
	return box;
}
