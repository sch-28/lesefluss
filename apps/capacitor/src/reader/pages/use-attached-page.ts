import { type RefObject, useLayoutEffect } from "react";

/** Puts a drawn page's element into `holder`, sized to fill it, and takes it out again when it changes. */
export function useAttachedPage(holder: RefObject<HTMLElement | null>, drawn: HTMLElement | null) {
	useLayoutEffect(() => {
		const host = holder.current;
		if (!host || !drawn) return;
		drawn.setAttribute("draggable", "false");
		drawn.setAttribute("aria-hidden", "true");
		drawn.style.width = "100%";
		drawn.style.height = "100%";
		drawn.style.display = "block";
		host.replaceChildren(drawn);
		return () => {
			if (drawn.parentNode === host) host.removeChild(drawn);
		};
	}, [holder, drawn]);
}
