import { offsetOf, type PageZoom, type ZoomFrame } from "./page-zoom";

/** The laid-out pages moved and scaled to where the store's zoom puts them, with no layout. */
export function scaleToZoom(
	strip: HTMLElement,
	pages: HTMLElement,
	state: PageZoom,
	frame: ZoomFrame | null,
	laidLevel: number,
) {
	if (!frame || state.zoom === laidLevel) {
		pages.style.transform = "";
		return;
	}
	const to = offsetOf(state, frame);
	const x = to.x - (pages.offsetLeft - strip.scrollLeft);
	const y = to.y + strip.scrollTop;
	pages.style.transformOrigin = "0 0";
	pages.style.transform = `translate(${x}px, ${y}px) scale(${state.zoom / laidLevel})`;
}
