/**
 * Whether a section reads right to left: most of its top-level blocks that name a direction
 * name rtl. A book has no direction of its own, only its blocks do.
 */
export function readsRightToLeft(sectionEl: HTMLElement): boolean {
	let balance = 0;
	for (const block of sectionEl.children) {
		const dir = block.getAttribute("dir");
		if (dir === "rtl") balance++;
		else if (dir === "ltr") balance--;
	}
	return balance > 0;
}

export { tapTurn } from "@/utils/tap-zones";

/** The turn a side of the screen asks for: in a right-to-left section the left side reads on. */
export const turnOfSide = (side: 1 | -1, rtl: boolean): 1 | -1 => (rtl ? -side : side) as 1 | -1;

const FORWARD_KEYS = new Set(["PageDown", " "]);
const BACK_KEYS = new Set(["PageUp"]);
const SIDE_KEYS: Record<string, 1 | -1> = { ArrowRight: 1, ArrowLeft: -1 };

/** The turn a key asks for, if any: the arrows name a side, the page keys and space the order. */
export function keyTurn(event: KeyboardEvent, rtl: boolean): 1 | -1 | null {
	const side = SIDE_KEYS[event.key];
	if (side) return turnOfSide(side, rtl);
	if (BACK_KEYS.has(event.key) || (event.key === " " && event.shiftKey)) return -1;
	return FORWARD_KEYS.has(event.key) ? 1 : null;
}

/** How far a box's middle lies from the side the section starts at, in reading order. */
export function fromReadingStart(rect: DOMRect, box: DOMRect, rtl: boolean): number {
	const middle = rect.left + rect.width / 2;
	return rtl ? box.right - middle : middle - box.left;
}
