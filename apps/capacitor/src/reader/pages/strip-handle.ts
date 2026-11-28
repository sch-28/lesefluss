import { isMotionReduced } from "@lesefluss/ui/use-prefers-reduced-motion";
import { placeAt, type StripGeometry, type StripPlace, yOf } from "./strip-geometry";
import { createScreenSteps } from "./strip-step";

/** A mounted scroll strip as its layout view drives it. */
export type StripHandle = {
	viewport: HTMLElement;
	/** The place at the viewport's top. */
	placeAtTop(): StripPlace;
	yOf(place: StripPlace): number;
	maxTop(): number;
	/** Scrolls there as the strip's own scroll, which the layout view reports as no user's; returns the top it reached. */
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

/** On e-ink a screen step keeps this much of the last screen in view. */
export const EINK_OVERLAP = 0.1;

export function createStripHandle(
	viewport: HTMLElement,
	geometry: () => StripGeometry,
	isEink: () => boolean,
): StripHandle {
	let ownTop: number | null = null;
	let last = viewport.scrollTop;
	const maxTop = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight);
	const steps = createScreenSteps(viewport, maxTop);
	return {
		viewport,
		placeAtTop: () => placeAt(geometry(), viewport.scrollTop),
		yOf: (place) => yOf(geometry(), place),
		maxTop,
		scrollTo(top) {
			viewport.scrollTop = Math.min(Math.max(top, 0), maxTop());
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
