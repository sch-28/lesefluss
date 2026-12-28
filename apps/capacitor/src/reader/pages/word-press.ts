import type { Point } from "./page-zoom";

/** One press as the page's words see it; each step says whether the press is taken from the page. */
export type WordPress = {
	/** A new press: a held finger selects the word under it, off every word `onHold` gets it; a mouse press notes whether it is on one. */
	down(at: Point, pointerType: string): void;
	/** True when the move is not the page's: a selection's end dragged, a mouse drag from a word, or a press that opened the page's menu. Past the slop a held finger selects nothing. */
	move(at: Point): boolean;
	/** The press went another way (a pinch, a lost pointer): holding it selects nothing now. */
	cancel(): void;
	/**
	 * True when the release is not the page's: a selecting press, a mouse's second click on a word
	 * (it selects the word, as a double click does in text), any press while one is open (a tap
	 * closes it), or a press that opened the page's menu.
	 */
	up(at: Point, time: number): boolean;
	isOnWord(): boolean;
	isOpen(): boolean;
	isFingerDown(): boolean;
	/** The menu opened under this press by itself (a mouse's): it is no tap or drag any more. */
	leaveToMenu(): void;
	/** The page acted on the last click (a turn, a step, a link): the next click starts no pair. */
	forgetClick(): void;
};
