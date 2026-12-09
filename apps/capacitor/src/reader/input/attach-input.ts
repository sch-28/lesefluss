import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { createTwoFingerTapDetector } from "@/pages/reader/two-finger-tap";
import type { MountedSection, ReaderLayout } from "../layouts/layout";
import type { DragTurn } from "../layouts/page-drag";
import { createEdgeScroll } from "./edge-scroll";
import type { SelectionEdge, ShownSelection, WordSelection } from "./selection";
import { watchSwipeTurns } from "./swipe-turns";
import { wordAtPoint } from "./word-at-point";
import { createWordSelector } from "./word-selection";

export { EDGE_HOLD_MS } from "./word-selection";

export type InputHandlers = {
	/** A tap on a word, reported only where the layout gives taps no other meaning (scroll). */
	wordTap?(word: number): void;
	/** Any layout: true when the tap opened something, and then it neither turns a page nor reaches `wordTap`. */
	annotationTap?(word: number | null, x: number, y: number): boolean;
	twoFingerTap(): void;
	/** Any layout: a tap on the book that opened nothing, after `wordTap`. */
	tap?(x: number): void;
	/** The selection changed, or went away. */
	selection(selection: ShownSelection | null): void;
	/** The saved highlight on this word: a long press there selects it. */
	highlightAt?(word: number): WordSelection | null;
	/** Page layout: a turn towards the screen side (1 right) a selection drag holds at, saving no position; false at the book's ends. */
	edgeTurn?(side: 1 | -1): boolean;
	/** Scroll layout: a mouse selection drag held at an edge scrolls by `dy`, as the native selection did (LESE-274). */
	edgeScroll?(dy: number): void;
	/** Page layout: a horizontal swipe, a user turn like a tap in the side zone `side` (1 right). */
	swipe?(side: 1 | -1): void;
	/** Page layout: a turn toward `side` the finger holds, or null where the page cannot follow. */
	dragTurn?(side: 1 | -1): DragTurn | null;
};

export type BookInput = {
	clearSelection(): void;
	/** Selects these words as if the user had; false while they are not mounted. */
	select(words: WordSelection): boolean;
	selection(): WordSelection | null;
	/** A selection handle's pointerdown: that end follows the pointer. */
	grab(edge: SelectionEdge, event: PointerEvent): void;
	stop(): void;
};

const MOVE_PX = 8;

type Press = { x: number; y: number; word: number | null; hadSelection: boolean };

/**
 * Touch, mouse and key input on the book text. It reports what the user did
 * and never moves the reading position itself: a word tap goes to the
 * handler, which hands it to the controller. The selection is the reader's
 * own; the browser's is never started.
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
	const selector = createWordSelector({
		target,
		sections: () => sections,
		report: (selection) => handlers.selection(selection),
		edgeTurn: handlers.edgeTurn,
	});
	let pressTimer: ReturnType<typeof setTimeout> | undefined;
	let press: Press | null = null;
	let pressAt: { x: number; y: number } | null = null;
	let hasLongPressed = false;
	/** A long press on a highlight selects it whole; only the handles resize it. */
	let longPressDrags = false;
	/** This press made or moved a selection: its click is no tap. */
	let pressSelected = false;
	let mouseSelecting = false;
	let dragFromY = 0;
	const twoFinger = createTwoFingerTapDetector(() => handlers.twoFingerTap());

	const longPress = (x: number, y: number) => {
		const word = wordAtPoint(sections, x, y);
		if (word === null) return;
		const highlight = handlers.highlightAt?.(word) ?? null;
		hasLongPressed = selector.begin(highlight ?? { start: word, end: word }, !highlight);
		longPressDrags = !highlight;
		pressSelected ||= hasLongPressed;
	};

	// Registered from the press on: a listener added once the scroll started could not cancel it.
	const holdScroll = (event: TouchEvent) => {
		if (hasLongPressed && event.cancelable) event.preventDefault();
	};
	const endTouch = () => {
		clearTimeout(pressTimer);
		doc.removeEventListener("touchmove", holdScroll);
		if (hasLongPressed) selector.settle();
	};

	const onTouchStart = (event: TouchEvent) => {
		twoFinger.touchstart(event);
		clearTimeout(pressTimer);
		if (event.touches.length !== 1) return;
		hasLongPressed = false;
		const { clientX: x, clientY: y } = event.touches[0];
		pressAt = { x, y };
		pressTimer = setTimeout(() => longPress(x, y), LONG_PRESS_MS);
		doc.addEventListener("touchmove", holdScroll, { passive: false });
	};
	const onTouchMove = (event: TouchEvent) => {
		twoFinger.touchmove(event);
		const touch = event.touches[0];
		if (!touch) return;
		if (hasLongPressed) {
			if (longPressDrags) selector.dragTo(touch.clientX, touch.clientY);
			return;
		}
		if (pressAt && Math.hypot(touch.clientX - pressAt.x, touch.clientY - pressAt.y) > MOVE_PX)
			clearTimeout(pressTimer);
	};
	const onTouchEnd = (event: TouchEvent) => {
		twoFinger.touchend(event);
		if (event.touches.length === 0) endTouch();
	};
	const onTouchCancel = () => {
		twoFinger.touchcancel();
		endTouch();
	};

	const onPointerDown = (event: PointerEvent) => {
		const hadSelection = selector.shown() !== null;
		const word = wordAtPoint(sections, event.clientX, event.clientY);
		press = { x: event.clientX, y: event.clientY, word, hadSelection };
		pressSelected = false;
	};
	const edge = handlers.edgeScroll
		? createEdgeScroll(target, () => dragFromY, MOVE_PX, handlers.edgeScroll, selector.dragTo)
		: null;
	const mouseDragTo = (x: number, y: number) => {
		selector.dragTo(x, y);
		edge?.dragAt(x, y);
	};

	// The button came up where no pointerup reached us (outside the window): on its next move anywhere,
	// over the chrome too, the selection settles and the edge scroll ends.
	const onAnyMove = (event: PointerEvent) => {
		if (event.buttons === 0) onPointerUp(event);
	};
	const onMouseMove = (event: PointerEvent) => {
		if (event.pointerType === "touch" || event.buttons !== 1 || !press) return;
		if (mouseSelecting) return mouseDragTo(event.clientX, event.clientY);
		if (press.word === null) return;
		if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= MOVE_PX) return;
		mouseSelecting = selector.begin({ start: press.word, end: press.word }, true);
		dragFromY = press.y;
		pressSelected ||= mouseSelecting;
		if (mouseSelecting) mouseDragTo(event.clientX, event.clientY);
	};
	const onPointerUp = (event: PointerEvent) => {
		if (event.pointerType === "touch" || !mouseSelecting) return;
		mouseSelecting = false;
		edge?.stop();
		selector.settle();
	};
	// Android's context menu would follow our long press.
	const onContextMenu = (event: Event) => {
		if (hasLongPressed) event.preventDefault();
	};
	const noNativeSelection = (event: Event) => event.preventDefault();

	const swallow = (event: Event) => {
		event.stopPropagation();
		event.preventDefault();
	};

	// A TalkBack activation clicks with no pointerdown first, and must not move the position.
	// Capture phase: a tap this input takes must stop the page layout's turn and the link taps below.
	const onClick = (event: MouseEvent) => {
		const down = press;
		press = null;
		if (!down) return;
		if (pressSelected) return swallow(event);
		if (down.hadSelection) {
			clearSelection();
			return swallow(event);
		}
		if ((event.target as Element | null)?.closest("a, img, button")) return;
		if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > MOVE_PX) return;
		// The press's own point: a click's coordinates are rounded, and in a gap the rounding can cross to the next word.
		const word = wordAtPoint(sections, down.x, down.y);
		const onWord = word !== null && word === down.word ? word : null;
		if (handlers.annotationTap?.(onWord, event.clientX, event.clientY)) return swallow(event);
		if (onWord !== null) handlers.wordTap?.(onWord);
		handlers.tap?.(event.clientX);
	};

	const onKey = (event: KeyboardEvent) => {
		if (event.key === "Escape" && selector.shown()) clearSelection();
	};

	function clearSelection() {
		mouseSelecting = false;
		edge?.stop();
		selector.clear();
	}

	const { swipe } = handlers;
	const stopSwipes = swipe
		? watchSwipeTurns(target, {
				hasLongPressed: () => hasLongPressed,
				locked() {
					clearTimeout(pressTimer);
					clearSelection();
				},
				turn: swipe,
				begin: handlers.dragTurn,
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
	target.addEventListener("contextmenu", onContextMenu);
	target.addEventListener("selectstart", noNativeSelection);
	target.addEventListener("dragstart", noNativeSelection);
	doc.addEventListener("pointerup", onPointerUp);
	doc.addEventListener("pointermove", onAnyMove);

	return {
		clearSelection,
		select: (words) => selector.begin(words, false),
		selection: selector.shown,
		grab: selector.grab,
		stop() {
			stopSections();
			stopSwipes();
			clearTimeout(pressTimer);
			edge?.stop();
			selector.clear();
			target.removeEventListener("touchstart", onTouchStart);
			target.removeEventListener("touchmove", onTouchMove);
			target.removeEventListener("touchend", onTouchEnd);
			target.removeEventListener("touchcancel", onTouchCancel);
			target.removeEventListener("pointerdown", onPointerDown);
			target.removeEventListener("pointermove", onMouseMove);
			target.removeEventListener("click", onClick, true);
			target.removeEventListener("keydown", onKey);
			target.removeEventListener("contextmenu", onContextMenu);
			target.removeEventListener("selectstart", noNativeSelection);
			target.removeEventListener("dragstart", noNativeSelection);
			doc.removeEventListener("pointerup", onPointerUp);
			doc.removeEventListener("pointermove", onAnyMove);
			doc.removeEventListener("touchmove", holdScroll);
		},
	};
}
