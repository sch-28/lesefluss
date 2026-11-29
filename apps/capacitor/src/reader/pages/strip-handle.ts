import { isMotionReduced } from "@lesefluss/ui/use-prefers-reduced-motion";
import { placeAt, type StripGeometry, type StripPlace, yOf } from "./strip-geometry";
import { createScreenSteps, EINK_OVERLAP } from "./strip-step";

/** A mounted scroll strip as its layout view drives it. */
export type StripHandle = {
	viewport: HTMLElement;
	/** The place at the viewport's top, as if scrolled no further than the pages go (a block after them scrolls on). */
	placeAtTop(): StripPlace;
	yOf(place: StripPlace): number;
	maxTop(): number;
	pagesMaxTop(): number;
	/** Scrolls there, no further than the pages go, as the strip's own scroll, which the layout view reports as no user's; returns the top it reached. */
	scrollTo(top: number): number;
	/** The top as of the last scroll: a strip that just got shorter has its scrollTop clamped already. */
	lastTop(): number;
	noteScroll(): void;
	/** The last scroll event was the strip's own scroll. */
	isOwnScroll(): boolean;
	clearOwn(): void;
	/** One screen on or back as the user's scroll: on e-ink at once and with a tenth kept, else as Page Down scrolls. */
	screen(by: 1 | -1): void;
};

export function createStripHandle(
	viewport: HTMLElement,
	geometry: () => StripGeometry,
	isEink: () => boolean,
): StripHandle {
	let ownTop: number | null = null;
	let last = viewport.scrollTop;
	const maxTop = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight);
	const pagesMaxTop = () => Math.min(maxTop(), geometry().total - viewport.clientHeight);
	const steps = createScreenSteps(viewport, maxTop);
	return {
		viewport,
		placeAtTop: () => placeAt(geometry(), Math.min(viewport.scrollTop, pagesMaxTop())),
		yOf: (place) => yOf(geometry(), place),
		maxTop,
		pagesMaxTop,
		scrollTo(top) {
			viewport.scrollTop = Math.max(Math.min(top, pagesMaxTop()), 0);
			ownTop = viewport.scrollTop;
			last = ownTop;
			return ownTop;
		},
		lastTop: () => last,
		noteScroll() {
			last = viewport.scrollTop;
			steps.noteScroll();
		},
		isOwnScroll: () => ownTop !== null && Math.abs(viewport.scrollTop - ownTop) < 1,
		clearOwn() {
			ownTop = null;
		},
		screen(by) {
			const height = viewport.clientHeight;
			const eink = isEink();
			const step = eink ? height * (1 - EINK_OVERLAP) : Math.max(height * 0.875, height - 40);
			const isInstant = eink || isMotionReduced();
			if (steps.step(by * step, isInstant)) last = viewport.scrollTop;
		},
	};
}
