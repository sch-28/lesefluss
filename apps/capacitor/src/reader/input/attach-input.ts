import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { createTwoFingerTapDetector } from "@/pages/reader/two-finger-tap";
import type { MountedSection, ReaderLayout } from "../layouts/layout";
import { selectedWords, selectWords, type WordSelection } from "./selection";
import { watchSwipeTurns } from "./swipe-turns";
import { caretAt, wordAtPoint } from "./word-at-point";

export type InputHandlers = {
	/** A tap on a word, reported only where the layout gives taps no other meaning (scroll). */
	wordTap?(word: number): void;
	/** Any layout: true when the tap opened something, and then it neither turns a page nor reaches `wordTap`. */
	annotationTap?(word: number | null, x: number, y: number): boolean;
	twoFingerTap(): void;
	/** Any layout: a tap on the book that opened nothing, after `wordTap`. */
	tap?(x: number): void;
	/** The selection settled on these words, or went away. */
	selection(words: WordSelection | null): void;
	/** Page layout: turns a page as a selection drag holds at the edge; false at the book's ends. */
	edgeTurn?(direction: 1 | -1): boolean;
	/** Page layout: a horizontal swipe, a user turn like a tap in a side zone. */
	swipe?(direction: 1 | -1): void;
};

export type BookInput = {
	clearSelection(): void;
	/** Selects these words as if the user had; false while they are not mounted. */
	select(words: WordSelection): boolean;
	/** While held, selection changes are not reported: a drawer over the selection may collapse it. */
	hold(held: boolean): void;
	stop(): void;
};

const MOVE_PX = 8;
/** Native handle drags fire no touch events, so a snap waits for the selection to rest this long. */
export const SETTLE_MS = 250;
export const EDGE_PX = 24;
export const EDGE_HOLD_MS = 500;

const same = (a: WordSelection | null, b: WordSelection | null) =>
	a === b || (!!a && !!b && a.start === b.start && a.end === b.end);

/**
 * Touch, mouse and key input on the book text. It reports what the user did
 * and never moves the reading position itself: a word tap goes to the
 * handler, which hands it to the controller.
 */
export function attachInput(
	target: HTMLElement,
	layout: Pick<ReaderLayout, "onSectionsChange">,
	handlers: InputHandlers,
): BookInput {
	const doc = target.ownerDocument;
	let sections: readonly MountedSection[] = [];
	const stopSections = layout.onSectionsChange((next) => {
		sections = next;
	});
	let shown: WordSelection | null = null;
	let pointers = 0;
	let held = false;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let pressTimer: ReturnType<typeof setTimeout> | undefined;
	let edgeTimer: ReturnType<typeof setTimeout> | undefined;
	let edgeSide: 1 | -1 | 0 = 0;
	let press: { x: number; y: number; word: number | null; hadSelection: boolean } | null = null;
	let pressAt: { x: number; y: number } | null = null;
	let hasLongPressed = false;
	const twoFinger = createTwoFingerTapDetector(() => handlers.twoFingerTap());

	const report = (words: WordSelection | null) => {
		if (same(words, shown)) return;
		shown = words;
		handlers.selection(words);
	};

	const settle = () => {
		clearTimeout(settleTimer);
		const selection = doc.getSelection();
		const words = selection ? selectedWords(selection, sections) : null;
		if (selection && words) selectWords(selection, sections, words);
		report(words);
	};

	const scheduleSettle = () => {
		clearTimeout(settleTimer);
		if (pointers === 0 && !held) settleTimer = setTimeout(settle, SETTLE_MS);
	};

	const stopEdge = () => {
		clearTimeout(edgeTimer);
		edgeSide = 0;
	};

	/** While a selection is dragged against a page edge, turn and carry the selection onto the new page. */
	const holdAtEdge = (x: number, y: number) => {
		if (!handlers.edgeTurn || !doc.getSelection()?.toString()) return stopEdge();
		const box = target.getBoundingClientRect();
		const side = x <= box.left + EDGE_PX ? -1 : x >= box.right - EDGE_PX ? 1 : 0;
		if (side === edgeSide) return;
		stopEdge();
		if (side === 0) return;
		edgeSide = side;
		const turnOnce = () => {
			if (!handlers.edgeTurn?.(side)) return stopEdge();
			const caret = caretAt(doc, x - side * EDGE_PX, y);
			if (caret) doc.getSelection()?.extend(caret.node, caret.offset);
			edgeTimer = setTimeout(turnOnce, EDGE_HOLD_MS);
		};
		edgeTimer = setTimeout(turnOnce, EDGE_HOLD_MS);
	};

	const longPress = (x: number, y: number) => {
		const word = wordAtPoint(sections, x, y);
		const selection = doc.getSelection();
		if (word === null || !selection) return;
		hasLongPressed = true;
		selectWords(selection, sections, { start: word, end: word });
		settle();
	};

	const onTouchStart = (event: TouchEvent) => {
		pointers = event.touches.length;
		twoFinger.touchstart(event);
		clearTimeout(pressTimer);
		if (event.touches.length !== 1) return;
		hasLongPressed = false;
		const { clientX: x, clientY: y } = event.touches[0];
		pressAt = { x, y };
		pressTimer = setTimeout(() => longPress(x, y), LONG_PRESS_MS);
	};
	const onTouchMove = (event: TouchEvent) => {
		twoFinger.touchmove(event);
		const touch = event.touches[0];
		if (!touch) return;
		if (pressAt && Math.hypot(touch.clientX - pressAt.x, touch.clientY - pressAt.y) > MOVE_PX)
			clearTimeout(pressTimer);
		holdAtEdge(touch.clientX, touch.clientY);
	};
	const onTouchEnd = (event: TouchEvent) => {
		pointers = event.touches.length;
		twoFinger.touchend(event);
		clearTimeout(pressTimer);
		stopEdge();
		scheduleSettle();
	};
	// The WebView's own long-press may take the gesture before ours fires.
	const onTouchCancel = () => {
		pointers = 0;
		twoFinger.touchcancel();
		clearTimeout(pressTimer);
		stopEdge();
		scheduleSettle();
	};

	const onPointerDown = (event: PointerEvent) => {
		const hadSelection = !doc.getSelection()?.isCollapsed;
		press = {
			x: event.clientX,
			y: event.clientY,
			word: hadSelection ? null : wordAtPoint(sections, event.clientX, event.clientY),
			hadSelection,
		};
		if (event.pointerType !== "touch") pointers = 1;
	};
	const onMouseMove = (event: PointerEvent) => {
		if (event.pointerType !== "touch" && event.buttons === 1)
			holdAtEdge(event.clientX, event.clientY);
	};
	const onPointerUp = (event: PointerEvent) => {
		if (event.pointerType === "touch") return;
		pointers = 0;
		stopEdge();
		scheduleSettle();
	};

	// A TalkBack activation clicks with no pointerdown first, and must not move the position.
	// Capture phase: an annotation tap must stop the page layout's turn on the text below.
	const onClick = (event: MouseEvent) => {
		const down = press;
		press = null;
		if (!down || down.hadSelection) return;
		if ((event.target as Element | null)?.closest("a, img")) return;
		if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > MOVE_PX) return;
		if (!doc.getSelection()?.isCollapsed) return;
		const word = wordAtPoint(sections, event.clientX, event.clientY);
		const onWord = word !== null && word === down.word ? word : null;
		if (handlers.annotationTap?.(onWord, event.clientX, event.clientY)) {
			event.stopPropagation();
			event.preventDefault();
			return;
		}
		if (onWord !== null) handlers.wordTap?.(onWord);
		handlers.tap?.(event.clientX);
	};

	const onKey = (event: KeyboardEvent) => {
		if (event.key !== "Escape" || !shown) return;
		clearSelection();
	};

	function clearSelection() {
		doc.getSelection()?.removeAllRanges();
		report(null);
	}

	const { swipe } = handlers;
	const stopSwipes = swipe
		? watchSwipeTurns(target, {
				hasLongPressed: () => hasLongPressed,
				locked() {
					clearTimeout(pressTimer);
					if (shown || !doc.getSelection()?.isCollapsed) clearSelection();
				},
				turn: swipe,
			})
		: () => {};

	const passive = { passive: true };
	target.addEventListener("touchstart", onTouchStart, passive);
	target.addEventListener("touchmove", onTouchMove, passive);
	target.addEventListener("touchend", onTouchEnd, passive);
	target.addEventListener("touchcancel", onTouchCancel, passive);
	target.addEventListener("pointerdown", onPointerDown);
	target.addEventListener("pointermove", onMouseMove);
	target.addEventListener("click", onClick, true);
	target.addEventListener("keydown", onKey);
	doc.addEventListener("pointerup", onPointerUp);
	doc.addEventListener("selectionchange", scheduleSettle);

	return {
		clearSelection,
		select(words) {
			const selection = doc.getSelection();
			if (!selection || !selectWords(selection, sections, words)) return false;
			settle();
			return true;
		},
		hold(next) {
			held = next;
			if (next) clearTimeout(settleTimer);
			else scheduleSettle();
		},
		stop() {
			stopSections();
			stopSwipes();
			clearTimeout(settleTimer);
			clearTimeout(pressTimer);
			stopEdge();
			target.removeEventListener("touchstart", onTouchStart);
			target.removeEventListener("touchmove", onTouchMove);
			target.removeEventListener("touchend", onTouchEnd);
			target.removeEventListener("touchcancel", onTouchCancel);
			target.removeEventListener("pointerdown", onPointerDown);
			target.removeEventListener("pointermove", onMouseMove);
			target.removeEventListener("click", onClick, true);
			target.removeEventListener("keydown", onKey);
			doc.removeEventListener("pointerup", onPointerUp);
			doc.removeEventListener("selectionchange", scheduleSettle);
		},
	};
}
