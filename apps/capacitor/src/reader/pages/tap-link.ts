import { isShownAt } from "./crop-box";

/** Set by `PageLinks` on each link it lays over a page. */
const LINK_SELECTOR = "[data-page-link]";

/** A link smaller than this still takes a tap this wide and tall around it. */
const MIN_TAP_PX = 44;
/** How long after a link's tap the browser's own click for that touch may still arrive. */
const TRAILING_CLICK_MS = 600;

/**
 * Follows the link under a tap at `at` (client px) inside `host`, or the nearest
 * one within reach of a small link; false when the tap hit none.
 */
export function tapLinkAt(
	host: HTMLElement | null,
	at: { x: number; y: number },
	selector = LINK_SELECTOR,
): boolean {
	if (!host) return false;
	let nearest: { link: HTMLElement; distance: number } | null = null;
	for (const link of host.querySelectorAll<HTMLElement>(selector)) {
		if (!isShownAt(link, at)) continue;
		const box = link.getBoundingClientRect();
		const dx = Math.max(box.left - at.x, 0, at.x - box.right);
		const dy = Math.max(box.top - at.y, 0, at.y - box.bottom);
		if (dx > Math.max(0, (MIN_TAP_PX - (box.right - box.left)) / 2)) continue;
		if (dy > Math.max(0, (MIN_TAP_PX - (box.bottom - box.top)) / 2)) continue;
		const distance = Math.hypot(dx, dy);
		if (!nearest || distance < nearest.distance) nearest = { link, distance };
	}
	if (!nearest) return false;
	stopDropping?.();
	nearest.link.click();
	dropTrailingClick();
	return true;
}

/** For a tap taken on pointerup by other means than a link: the same touch's click must not count. */
export function dropClickAfterTap() {
	stopDropping?.();
	dropTrailingClick();
}

/**
 * The tap is followed on pointerup, so the browser's click for the same touch
 * comes after it and lands on whatever the link put under the finger: the web
 * link's Open link, or Read here after a jump. That click must not count.
 */
let stopDropping: (() => void) | null = null;
function dropTrailingClick() {
	const drop = (event: MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
		done();
	};
	const done = () => {
		window.removeEventListener("click", drop, true);
		clearTimeout(timer);
		stopDropping = null;
	};
	stopDropping = done;
	window.addEventListener("click", drop, true);
	const timer = setTimeout(done, TRAILING_CLICK_MS);
}
