import { type PointerEvent, useEffect, useMemo, useRef } from "react";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { pagePressesOnly } from "./bar-presses";
import type { PageSelectInput } from "./page-selection";
import { isOnButton, TAP_SLOP_PX } from "./page-zones";
import type { Point } from "./page-zoom";

type Held = {
	from: Point;
	/** A mouse press on a word: dragged, it selects instead of panning or scrolling. */
	isOnWord: boolean;
	isSelecting: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

/** One press as the page's words see it; each step says whether the press is theirs. */
export type WordPress = {
	/** A new press: a held finger selects the word under it, a mouse press notes whether it is on one. */
	down(at: Point, pointerType: string): void;
	/** True when the move is the words': a selection's end dragged, or a mouse drag from a word. Past the slop a held finger selects nothing. */
	move(at: Point): boolean;
	/** The press went another way (a pinch, a lost pointer): holding it selects nothing now. */
	cancel(): void;
	/** True when the release is the words': a selecting press, or any press while one is open (a tap closes it). */
	up(at: Point): boolean;
	isOnWord(): boolean;
	isOpen(): boolean;
};

/** A view's presses on its pages' words; with no `select` (no page text, a pin to place) none is theirs. */
export function useWordPress(select: PageSelectInput | null | undefined): WordPress {
	const selectRef = useRef(select);
	selectRef.current = select;
	const held = useRef<Held | null>(null);
	useEffect(() => () => clearTimeout(held.current?.timer), []);
	return useMemo(() => {
		const cancel = () => {
			const press = held.current;
			clearTimeout(press?.timer);
			if (press) press.isOnWord = false;
			if (press?.isSelecting) selectRef.current?.settle();
		};
		return {
			down(at, pointerType) {
				clearTimeout(held.current?.timer);
				held.current = null;
				const words = selectRef.current;
				if (!words) return;
				const press: Held = { from: at, isOnWord: false, isSelecting: false };
				held.current = press;
				if (pointerType === "mouse") press.isOnWord = words.isOnWord(at);
				else
					press.timer = setTimeout(() => {
						if (held.current === press) press.isSelecting = words.begin(at);
					}, LONG_PRESS_MS);
			},
			move(at) {
				const press = held.current;
				const words = selectRef.current;
				if (!press || !words) return false;
				if (press.isSelecting) {
					words.extend(at);
					return true;
				}
				if (Math.hypot(at.x - press.from.x, at.y - press.from.y) <= TAP_SLOP_PX)
					return press.isOnWord;
				clearTimeout(press.timer);
				if (!press.isOnWord) return false;
				press.isOnWord = false;
				press.isSelecting = words.begin(press.from);
				if (press.isSelecting) words.extend(at);
				return true;
			},
			cancel,
			up(at) {
				const press = held.current;
				clearTimeout(press?.timer);
				held.current = null;
				const words = selectRef.current;
				if (press?.isSelecting) words?.settle();
				if (press?.isSelecting) return true;
				if (!words?.isOpen()) return false;
				const from = press?.from ?? at;
				if (Math.hypot(at.x - from.x, at.y - from.y) <= TAP_SLOP_PX) words.close();
				return true;
			},
			isOnWord: () => held.current?.isOnWord ?? false,
			isOpen: () => selectRef.current?.isOpen() ?? false,
		};
	}, []);
}

type Handler = (event: PointerEvent<HTMLElement>) => void;
type Handlers = {
	onPointerDown: Handler;
	onPointerMove: Handler;
	onPointerUp: Handler;
	onPointerCancel: Handler;
};

const pointOf = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });

/** The strip's pointers with its words first: a move or release they take neither scrolls nor taps. */
export function withWordPress(handlers: Handlers, words: WordPress): Handlers {
	return pagePressesOnly<PointerEvent<HTMLElement>, Handlers>({
		onPointerDown(event) {
			if (!event.isPrimary) words.cancel();
			else if (event.button === 0 && !isOnButton(event))
				words.down(pointOf(event), event.pointerType);
			handlers.onPointerDown(event);
		},
		onPointerMove(event) {
			if (!event.isPrimary || !words.move(pointOf(event))) handlers.onPointerMove(event);
		},
		onPointerUp(event) {
			if (event.isPrimary && words.up(pointOf(event))) handlers.onPointerCancel(event);
			else handlers.onPointerUp(event);
		},
		onPointerCancel(event) {
			words.cancel();
			handlers.onPointerCancel(event);
		},
	});
}
