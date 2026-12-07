import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type DetailWish, detailWishes, type ShownPage } from "./page-detail";
import type { PageRenderer } from "./page-renderer";
import { ZOOM_FIT } from "./page-zoom";
import { placeAt, type StripGeometry } from "./strip-geometry";
import type { LaidZoom } from "./use-laid-zoom";
import { usePageDetail } from "./use-page-detail";

/** Without `scrollend` (WebView before 114) a scroll counts as ended after this long without one. */
const SCROLL_QUIET_MS = 100;
const NO_WISHES: DetailWish[] = [];

function shownPages(
	renderer: PageRenderer,
	strip: HTMLElement,
	pages: HTMLElement,
	at: StripGeometry,
) {
	const top = strip.scrollTop;
	const from = placeAt(at, top).page;
	const to = placeAt(at, top + strip.clientHeight).page;
	const shown: ShownPage[] = [];
	for (let index = from; index <= to; index++) {
		const size = renderer.size(index);
		if (!size) continue;
		shown.push({
			index,
			size,
			box: {
				x: pages.offsetLeft - strip.scrollLeft,
				y: at.tops[index] - top,
				width: pages.offsetWidth,
				height: at.heights[index],
			},
		});
	}
	return shown;
}

/**
 * The zoomed strip's sharp details: what is on screen once a zoom is laid out and once a
 * scroll ends, none at fit and nothing new while a pinch or Ctrl + wheel still zooms.
 */
export function useStripDetail(
	renderer: PageRenderer,
	host: RefObject<HTMLDivElement | null>,
	pages: RefObject<HTMLDivElement | null>,
	geometry: StripGeometry | null,
	{ level, isHeld }: Pick<LaidZoom, "level" | "isHeld">,
) {
	const [wishes, setWishes] = useState<DetailWish[]>(NO_WISHES);
	const settle = useRef(() => {});
	settle.current = () => {
		const strip = host.current;
		const laid = pages.current;
		if (!strip || !laid || !geometry || level <= ZOOM_FIT) return setWishes(NO_WISHES);
		const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio;
		const view = { width: strip.clientWidth, height: strip.clientHeight };
		const next = detailWishes(
			shownPages(renderer, strip, laid, geometry),
			view,
			dpr,
			renderer.sharpestAt,
		);
		setWishes((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: settles again on each new layout
	useLayoutEffect(() => settle.current(), [geometry, level]);
	useEffect(() => {
		const strip = host.current;
		if (!strip) return;
		const onEnd = () => settle.current();
		if ("onscrollend" in window) {
			strip.addEventListener("scrollend", onEnd);
			return () => strip.removeEventListener("scrollend", onEnd);
		}
		let quiet: ReturnType<typeof setTimeout> | undefined;
		const onScroll = () => {
			clearTimeout(quiet);
			quiet = setTimeout(onEnd, SCROLL_QUIET_MS);
		};
		strip.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			clearTimeout(quiet);
			strip.removeEventListener("scroll", onScroll);
		};
	}, [host]);
	return usePageDetail(renderer, isHeld ? null : level > ZOOM_FIT ? wishes : NO_WISHES);
}
