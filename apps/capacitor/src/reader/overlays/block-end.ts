/** The box of the block's last line of text, where its words end. */
function lastLineOf(block: HTMLElement): DOMRect | null {
	const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	let last: Text | null = null;
	for (let node = walker.nextNode(); node; node = walker.nextNode())
		if ((node as Text).data.trim()) last = node as Text;
	if (!last) return null;
	const range = block.ownerDocument.createRange();
	range.setStart(last, 0);
	range.setEnd(last, last.data.trimEnd().length);
	return [...range.getClientRects()].filter((r) => r.width > 0).at(-1) ?? null;
}

const ROOM = "lf-discussion-room";

export type Placed = "beside" | "below" | null;

/**
 * After the block's last word, or, when that line leaves no room in its column, at the
 * column's right edge one line lower, in room the block makes below its words: never over
 * its words or the next block's, and the column keeps its width.
 */
export function placeAtBlockEnd(el: HTMLElement, block: HTMLElement, origin: DOMRect): Placed {
	const line = lastLineOf(block);
	const column = [...block.getClientRects()].at(-1);
	if (!line || !column) return null;
	const { width, height } = el.getBoundingClientRect();
	const gap = line.height / 4;
	const fits = line.right + gap + width <= column.right;
	const left = fits ? line.right + gap : column.right - width;
	const top = fits ? line.top + (line.height - height) / 2 : line.bottom;
	el.style.left = `${left - origin.left}px`;
	el.style.top = `${top - origin.top}px`;
	if (!fits) {
		block.classList.add(ROOM);
		block.style.setProperty("--lf-discussion-room", `${height}px`);
	}
	return fits ? "beside" : "below";
}

export function clearRooms(root: HTMLElement): void {
	for (const block of root.querySelectorAll<HTMLElement>(`.${ROOM}`)) {
		block.classList.remove(ROOM);
		block.style.removeProperty("--lf-discussion-room");
	}
}
