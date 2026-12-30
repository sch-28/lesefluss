import { useEffect, useMemo, useRef } from "react";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { clickPairs } from "./click-pairs";
import type { PageSelectInput } from "./page-selection";
import { TAP_SLOP_PX } from "./page-zones";
import type { Point } from "./page-zoom";
import type { WordPress } from "./word-press";

const UNREAD_RETRY_MS = 100;

type Held = {
	from: Point;
	/** A mouse press on a word: dragged, it selects instead of panning or scrolling. */
	isOnWord: boolean;
	isSelecting: boolean;
	isMouse: boolean;
	/** The press opened the page's menu: nothing more comes of it. */
	isMenu: boolean;
	isCancelled?: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

/**
 * A view's presses on its pages' words; with no `select` (no page text, a pin to place) none is
 * theirs. `onHold` answers whether a held finger off every word opened the page's menu, or that
 * the page's words are still unread: the finger is then asked about again while it stays.
 */
export function useWordPress(
	select: PageSelectInput | null | undefined,
	onHold?: ((at: Point) => boolean | "unread") | null,
): WordPress {
	const selectRef = useRef(select);
	selectRef.current = select;
	const holdRef = useRef(onHold);
	holdRef.current = onHold;
	const held = useRef<Held | null>(null);
	useEffect(() => () => clearTimeout(held.current?.timer), []);
	return useMemo(() => {
		const clicks = clickPairs();
		const cancel = () => {
			const press = held.current;
			clearTimeout(press?.timer);
			if (press) Object.assign(press, { isOnWord: false, isCancelled: true });
			if (press?.isSelecting) selectRef.current?.settle();
		};
		return {
			down(at, pointerType) {
				clearTimeout(held.current?.timer);
				held.current = null;
				const words = selectRef.current;
				const isMouse = pointerType === "mouse";
				const press: Held = {
					from: at,
					isOnWord: false,
					isSelecting: false,
					isMouse,
					isMenu: false,
				};
				held.current = press;
				if (isMouse) press.isOnWord = words?.isOnWord(at) ?? false;
				if (!press.isOnWord) clicks.forget();
				if (isMouse) return;
				const hold = () => {
					if (held.current !== press) return;
					const words = selectRef.current;
					press.isSelecting = words?.begin(at) ?? false;
					if (press.isSelecting || words?.isOpen()) return;
					const isMenu = holdRef.current?.(at) ?? false;
					if (isMenu === "unread") press.timer = setTimeout(hold, UNREAD_RETRY_MS);
					else press.isMenu = isMenu;
				};
				press.timer = setTimeout(hold, LONG_PRESS_MS);
			},
			move(at) {
				const press = held.current;
				const words = selectRef.current;
				if (!press) return false;
				if (press.isMenu) return true;
				if (press.isSelecting) {
					words?.extend(at);
					return true;
				}
				if (Math.hypot(at.x - press.from.x, at.y - press.from.y) <= TAP_SLOP_PX)
					return press.isOnWord;
				clearTimeout(press.timer);
				if (!press.isOnWord || !words) return false;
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
				if (press?.isSelecting || press?.isMenu) return true;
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
			isFingerDown() {
				const press = held.current;
				return !!press && !press.isMouse && !press.isCancelled;
			},
			leaveToMenu() {
				if (held.current) held.current.isMenu = true;
			},
			isOpen: () => selectRef.current?.isOpen() ?? false,
			forgetClick: () => clicks.forget(),
		};
	}, []);
}
