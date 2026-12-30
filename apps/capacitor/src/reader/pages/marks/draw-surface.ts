import { isShownAt } from "../crop-box";

/** Where a press's page is found under a pointer: the marks layer is on every shown page. */
export const MARKS_SURFACE = "data-marks-surface";

/** The page a press began on: its index, where it lies on screen, and its marks layer. */
export type DrawSurface = { page: number; rect: DOMRect; element: Element };

/** The page under a client point, among the marks layers inside `root`. */
export function surfaceAt(root: HTMLElement, at: { x: number; y: number }): DrawSurface | null {
	for (const element of root.querySelectorAll(`[${MARKS_SURFACE}]`)) {
		const rect = element.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) continue;
		if (at.x < rect.left || at.x > rect.right || at.y < rect.top || at.y > rect.bottom) continue;
		if (!isShownAt(element, at)) continue;
		return { page: Number(element.getAttribute(MARKS_SURFACE)), rect, element };
	}
	return null;
}
