import { useEffect, useMemo, useRef } from "react";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { clickPairs } from "./click-pairs";
import type { PageSelectInput } from "./page-selection";
import { TAP_SLOP_PX } from "./page-zones";
import type { Point } from "./page-zoom";

type Held = {
	from: Point;
	/** A mouse press on a word: dragged, it selects instead of panning or scrolling. */
	isOnWord: boolean;
	isSelecting: boolean;
	isMouse: boolean;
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
	/**
	 * True when the release is the words': a selecting press, a mouse's second click on a word
	 * (it selects the word, as a double click does in text), or any press while one is open (a tap closes it).
	 */
	up(at: Point, time: number): boolean;
	isOnWord(): boolean;
	isOpen(): boolean;
	/** The page acted on the last click (a turn, a step, a link): the next click starts no pair. */
	forgetClick(): void;
};

/** A view's presses on its pages' words; with no `select` (no page text, a pin to place) none is theirs. */
export function useWordPress(select: PageSelectInput | null | undefined): WordPress {
	const selectRef = useRef(select);
	selectRef.current = select;
	const held = useRef<Held | null>(null);
	useEffect(() => () => clearTimeout(held.current?.timer), []);
	return useMemo(() => {
		const clicks = clickPairs();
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
				const isMouse = pointerType === "mouse";
				const press: Held = { from: at, isOnWord: false, isSelecting: false, isMouse };
				held.current = press;
				if (isMouse) press.isOnWord = words.isOnWord(at);
				if (!press.isOnWord) clicks.forget();
				if (isMouse) return;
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
			up(at, time) {
				const press = held.current;
				clearTimeout(press?.timer);
				held.current = null;
				const words = selectRef.current;
				if (press?.isSelecting) words?.settle();
				if (press?.isSelecting) return true;
				if (!words) return false;
				if (!words.isOpen()) {
					if (!press?.isMouse || !press.isOnWord || !clicks.isSecond(at, time)) return false;
					if (!words.begin(at)) return false;
					words.settle();
					return true;
				}
				clicks.forget();
				const from = press?.from ?? at;
				if (Math.hypot(at.x - from.x, at.y - from.y) <= TAP_SLOP_PX) words.close();
				return true;
			},
			isOnWord: () => held.current?.isOnWord ?? false,
			isOpen: () => selectRef.current?.isOpen() ?? false,
			forgetClick: () => clicks.forget(),
		};
	}, []);
}
