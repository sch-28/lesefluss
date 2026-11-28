import { type RefObject, useEffect, useRef, useState } from "react";
import { publishLinkOpen } from "@/test-hooks/reader";
import { openLink } from "@/utils/open-link";
import { focusBack } from "./focus-back";
import { ImageZoom, type Zoomed } from "./image-zoom";

export function openBookLink(href: string) {
	if (import.meta.env.DEV) publishLinkOpen(href);
	openLink(href);
}

type OnAnchor = (anchor: HTMLAnchorElement) => void;

/**
 * A web link opens outside the reader, as on the classic reader, an in-book
 * anchor goes to `onAnchor`, a figure opens full screen. The layouts and the
 * input skip taps on links and images, so none of them turns a page.
 */
export function useBookTaps(
	hostRef: RefObject<HTMLElement | null>,
	onAnchor: OnAnchor,
	isHidden: boolean,
) {
	const [zoomed, setZoomed] = useState<Zoomed | null>(null);
	const onAnchorRef = useRef(onAnchor);
	onAnchorRef.current = onAnchor;
	// The host listens for clicks: a screen reader needs its name, and none while RSVP hides it.
	useEffect(() => {
		const host = hostRef.current;
		host?.setAttribute("role", "document");
		host?.setAttribute("aria-label", "Book text");
		if (isHidden) host?.setAttribute("aria-hidden", "true");
		else host?.removeAttribute("aria-hidden");
	}, [hostRef, isHidden]);
	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const onClick = (event: MouseEvent) => {
			const target = event.target as Element | null;
			const link = target?.closest<HTMLAnchorElement>("a.lf-link, a.lf-footnote-ref");
			if (link) {
				event.preventDefault();
				if (!link.hasAttribute("href")) onAnchorRef.current(link);
				else openBookLink(link.href);
				return;
			}
			const image = target?.closest<HTMLImageElement>("img.lf-image");
			if (image?.src)
				setZoomed({
					src: image.src,
					alt: image.alt,
					isInverted: getComputedStyle(image).filter.includes("invert"),
				});
		};
		const onKey = (event: KeyboardEvent) => {
			const link = (event.target as Element).closest?.("a.lf-link:not([href]), a.lf-footnote-ref");
			if (event.key === "Enter" && link instanceof HTMLElement) link.click();
		};
		host.addEventListener("click", onClick);
		host.addEventListener("keydown", onKey);
		return () => {
			host.removeEventListener("click", onClick);
			host.removeEventListener("keydown", onKey);
		};
	}, [hostRef]);
	return (
		<ImageZoom
			image={zoomed}
			onClose={() => setZoomed(null)}
			onCloseAutoFocus={(event) => focusBack(event, hostRef.current, null)}
		/>
	);
}
