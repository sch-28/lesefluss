import { dragStep, tick } from "@/services/haptics";
import { type MountedSection, sectionHolding } from "../layouts/layout";
import {
	rangeOfWords,
	type SelectionEdge,
	type ShownSelection,
	sameWords,
	type WordSelection,
} from "./selection";
import { wordAtPoint } from "./word-at-point";

export const EDGE_PX = 24;
export const EDGE_HOLD_MS = 500;

export type WordSelector = {
	shown(): WordSelection | null;
	/** A new selection of `words`, still moving while the long press that made it holds. */
	begin(words: WordSelection, moving: boolean): boolean;
	/** The moving end follows the finger, word by word; at a page edge the page turns after a hold. */
	dragTo(x: number, y: number): void;
	/** The finger or the handle let go. */
	settle(): void;
	/** A handle's press: that end moves with the pointer until it lets go. */
	grab(edge: SelectionEdge, event: PointerEvent): void;
	clear(): void;
};

/**
 * The reader's own word selection, as on the classic reader: a fixed end and
 * a moving one, both whole words. Nothing here touches the DOM selection.
 */
export function createWordSelector(on: {
	target: HTMLElement;
	sections(): readonly MountedSection[];
	report(selection: ShownSelection | null): void;
	/** Page layout: a turn that saves no position; false at the book's ends. */
	edgeTurn?(direction: 1 | -1): boolean;
}): WordSelector {
	let fixed = 0;
	let moving = 0;
	let shown: ShownSelection | null = null;
	let ids = 0;
	let edgeTimer: ReturnType<typeof setTimeout> | undefined;
	let edgeSide: 1 | -1 | 0 = 0;
	let point = { x: 0, y: 0 };
	/** A handle sits below its line: the pointer's offset from the word's middle. */
	let grabDy = 0;
	let release = () => {};

	const show = (isMoving: boolean, fresh = false) => {
		const words = { start: Math.min(fixed, moving), end: Math.max(fixed, moving) };
		if (!fresh && shown && shown.moving === isMoving && sameWords(shown.words, words)) return;
		shown = { id: fresh || !shown ? ++ids : shown.id, words, moving: isMoving };
		on.report(shown);
	};

	const stopEdge = () => {
		clearTimeout(edgeTimer);
		edgeSide = 0;
	};

	const extendTo = (x: number, y: number) => {
		const word = wordAtPoint(on.sections(), x, y);
		if (!shown || word === null || word === moving) return;
		moving = word;
		dragStep();
		show(true);
	};

	const holdAtEdge = () => {
		const box = on.target.getBoundingClientRect();
		const { x } = point;
		const side = !on.edgeTurn ? 0 : x <= box.left + EDGE_PX ? -1 : x >= box.right - EDGE_PX ? 1 : 0;
		if (side === edgeSide) return;
		stopEdge();
		if (side === 0) return;
		edgeSide = side;
		const turnOnce = () => {
			if (!shown || !on.edgeTurn?.(side)) return stopEdge();
			extendTo(point.x - side * EDGE_PX, point.y - grabDy);
			edgeTimer = setTimeout(turnOnce, EDGE_HOLD_MS);
		};
		edgeTimer = setTimeout(turnOnce, EDGE_HOLD_MS);
	};

	const dragTo = (x: number, y: number) => {
		if (!shown) return;
		point = { x, y };
		extendTo(x, y - grabDy);
		holdAtEdge();
	};

	const settle = () => {
		stopEdge();
		release();
		grabDy = 0;
		if (shown?.moving) show(false);
	};

	const middleOf = (word: number, edge: SelectionEdge) => {
		const rects = [
			...(sectionHolding(on.sections(), word)?.textMap.wordRange(word)?.getClientRects() ?? []),
		];
		const rect = edge === "start" ? rects[0] : rects[rects.length - 1];
		return rect ? rect.top + rect.height / 2 : null;
	};

	return {
		shown: () => shown?.words ?? null,
		begin(words, isMoving) {
			if (!rangeOfWords(on.sections(), words)) return false;
			settle();
			fixed = words.start;
			moving = words.end;
			if (isMoving) tick();
			show(isMoving, true);
			return true;
		},
		dragTo,
		settle,
		grab(edge, event) {
			if (!shown) return;
			event.preventDefault();
			settle();
			const { start, end } = shown.words;
			[fixed, moving] = edge === "start" ? [end, start] : [start, end];
			const middle = middleOf(moving, edge);
			grabDy = middle === null ? 0 : event.clientY - middle;
			show(true);
			const view = on.target.ownerDocument.defaultView ?? window;
			const onMove = (e: PointerEvent) => dragTo(e.clientX, e.clientY);
			view.addEventListener("pointermove", onMove);
			view.addEventListener("pointerup", settle);
			view.addEventListener("pointercancel", settle);
			release = () => {
				view.removeEventListener("pointermove", onMove);
				view.removeEventListener("pointerup", settle);
				view.removeEventListener("pointercancel", settle);
				release = () => {};
			};
		},
		clear() {
			stopEdge();
			release();
			if (!shown) return;
			shown = null;
			on.report(null);
		},
	};
}
