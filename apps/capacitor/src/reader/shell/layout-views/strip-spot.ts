import type { StripPlace } from "../../pages/strip-geometry";
import type { HeldStrip } from "../../pages/strip-hold";

/** Fractions of the view's height: where a jump lands a spot, and how low it may lie and count as shown. */
const LANDS_AT = 0.25;
const SHOWN_WITHIN = 0.8;

/**
 * The scroll top that brings a place on a page into view: the strip's own top where it shows
 * already, null where the page's top shows it too.
 */
export function spotTop(
	strip: HeldStrip,
	place: StripPlace,
	inset: number,
	isCurrentPage: boolean,
): number | null {
	const height = strip.viewport.clientHeight;
	const y = strip.yOf(place);
	const above = y - strip.top();
	if (isCurrentPage && above >= inset && above < height * SHOWN_WITHIN) return strip.top();
	if (y - strip.yOf({ page: place.page, fraction: 0 }) < height / 2) return null;
	return y - height * LANDS_AT;
}
