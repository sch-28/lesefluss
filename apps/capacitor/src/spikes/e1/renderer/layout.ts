export type Layout = {
	/** Moves the view so the word is on screen; never saves. */
	seek(word: number): void;
	/** Seeks only when the word is off screen; read-aloud and RSVP drive the view through this. */
	follow(word: number): void;
	firstVisibleWord(): number | null;
	isVisible(word: number): boolean;
	/** After a font or viewport change: lays out again and re-seeks the kept word. */
	relayout(): void;
	mountedSections(): number;
	/** Scroll only: the word's top relative to the viewport top, for the drift checks. */
	wordOffset?(word: number): number | null;
	/** Scroll only: how far the first visible word moved during each idle prepend or trim. */
	idleShifts?(): number[];
	destroy(): void;
};

export function rectInside(rect: DOMRect, box: DOMRect): boolean {
	return (
		rect.bottom > box.top + 1 &&
		rect.top < box.bottom - 1 &&
		rect.right > box.left + 1 &&
		rect.left < box.right - 1
	);
}
