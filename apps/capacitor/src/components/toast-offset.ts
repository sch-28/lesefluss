/** Fixed bottom controls a toast must sit above carry this attribute. */
export const TOAST_CLEAR_ATTR = "data-toast-clear";

const CSS_VAR = "--toast-bottom";
const GAP_PX = 8;
// The pill's width: sonner's --width (packages/ui sonner.tsx), inside its 16px phone gutters.
const COLUMN_MAX_PX = 380;
const GUTTER_PX = 16;
// A side panel is as tall as the window: lifting a toast over it would put it at the top edge.
const SHEET = '[data-slot="drawer-content"]:not([data-vaul-drawer-direction="right"])';
// Room a toast needs above a sheet; a taller sheet lets the toast cover its header, never its entries.
const MIN_ROOM_ABOVE_SHEET_PX = 80;

/**
 * Pixels from the viewport bottom to the top of the highest visible fixed
 * control under the toast column, or 0 when none is there. Controls in the top
 * half are headers, not bars, and never push a toast up; an open bottom sheet
 * does, however tall, so a toast never covers its entries.
 */
export function measureToastLift(): number {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const sidebar = document.querySelector("[data-desktop-sidebar]")?.getBoundingClientRect();
	const contentLeft = sidebar && sidebar.width > 0 ? sidebar.right : 0;
	const centre = (contentLeft + vw) / 2;
	const half = Math.min(vw - contentLeft - 2 * GUTTER_PX, COLUMN_MAX_PX) / 2;
	const left = centre - half;
	const right = centre + half;
	let lift = 0;
	for (const el of document.querySelectorAll<HTMLElement>(`[${TOAST_CLEAR_ATTR}]`)) {
		const r = el.getBoundingClientRect();
		if (r.width === 0 || r.height === 0) continue;
		if (r.top < vh / 2 || r.right <= left || r.left >= right) continue;
		lift = Math.max(lift, vh - r.top);
	}
	for (const el of document.querySelectorAll<HTMLElement>(SHEET)) {
		const r = el.getBoundingClientRect();
		if (r.width === 0 || r.height === 0 || r.right <= left || r.left >= right) continue;
		lift = Math.max(lift, Math.min(vh - r.top, vh - MIN_ROOM_ABOVE_SHEET_PX));
	}
	return lift;
}

let lastValue = "";

export function updateToastBottom(): void {
	const lift = measureToastLift();
	const value =
		lift > 0 ? `${Math.ceil(lift) + GAP_PX}px` : `calc(var(--safe-bottom, 0px) + ${GAP_PX + 4}px)`;
	if (value === lastValue && document.documentElement.style.getPropertyValue(CSS_VAR)) return;
	lastValue = value;
	document.documentElement.style.setProperty(CSS_VAR, value);
}

const OFFSET_POLL_MS = 250;

/**
 * Keeps the offset current while a toast shows. A bar that mounts under a
 * showing toast is measured before the next tap reaches it (the observer runs
 * right after the DOM change), so the toast never covers it and swallows the
 * tap; the poll follows bars that only slide or resize.
 */
export function watchToastClearance(): () => void {
	updateToastBottom();
	const observer = new MutationObserver(updateToastBottom);
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: [TOAST_CLEAR_ATTR],
	});
	const id = setInterval(updateToastBottom, OFFSET_POLL_MS);
	return () => {
		observer.disconnect();
		clearInterval(id);
	};
}
