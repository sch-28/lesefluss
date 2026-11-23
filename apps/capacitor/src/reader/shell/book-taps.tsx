import { type RefObject, useEffect, useRef, useState } from "react";
import { publishLinkOpen } from "@/test-hooks/reader";
import { openLink } from "@/utils/open-link";
import { ImageZoom, type Zoomed } from "./image-zoom";

type OnAnchor = (anchor: HTMLAnchorElement) => void;

/**
 * A web link opens outside the reader, as on the classic reader, an in-book
 * anchor goes to `onAnchor`, a figure opens full screen. The layouts and the
 * input skip taps on links and images, so none of them turns a page.
 */
export function useBookTaps(hostRef: RefObject<HTMLElement | null>, onAnchor: OnAnchor) {
	const [zoomed, setZoomed] = useState<Zoomed | null>(null);
	const onAnchorRef = useRef(onAnchor);
	onAnchorRef.current = onAnchor;
	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		// A tap that ends a selection only ends it, as on the classic reader; by the click the selection is gone.
		let hadSelection = false;
		const onPointerDown = () => {
			hadSelection = !document.getSelection()?.isCollapsed;
		};
		const onClick = (event: MouseEvent) => {
			const endsSelection = hadSelection || !document.getSelection()?.isCollapsed;
			hadSelection = false;
			if (endsSelection) {
				event.preventDefault();
				return;
			}
			const target = event.target as Element | null;
			const link = target?.closest<HTMLAnchorElement>("a.lf-link, a.lf-footnote-ref");
			if (link) {
				event.preventDefault();
				if (!link.hasAttribute("href")) onAnchorRef.current(link);
				else {
					if (import.meta.env.DEV) publishLinkOpen(link.href);
					openLink(link.href);
				}
				return;
			}
			const image = target?.closest<HTMLImageElement>("img.lf-image");
			if (image?.src) setZoomed({ src: image.src, alt: image.alt });
		};
		const onKey = (event: KeyboardEvent) => {
			const link = (event.target as Element).closest?.("a.lf-link:not([href]), a.lf-footnote-ref");
			if (event.key === "Enter" && link instanceof HTMLElement) link.click();
		};
		host.addEventListener("pointerdown", onPointerDown, true);
		host.addEventListener("click", onClick);
		host.addEventListener("keydown", onKey);
		return () => {
			host.removeEventListener("pointerdown", onPointerDown, true);
			host.removeEventListener("click", onClick);
			host.removeEventListener("keydown", onKey);
		};
	}, [hostRef]);
	return (
		<ImageZoom
			image={zoomed}
			onClose={() => setZoomed(null)}
			onCloseAutoFocus={(event) => {
				// No trigger to return to: the focus would land on the body and keys would stop paging.
				event.preventDefault();
				hostRef.current?.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
			}}
		/>
	);
}
