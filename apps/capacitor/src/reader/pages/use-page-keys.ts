import { useEffect, useRef } from "react";
import { type PageKeyMove, pageKeyMove } from "./page-key-move";
import type { Direction } from "./page-zoom";

/**
 * The page keys, acted on as the key comes up, so a held key turns once; the key going down is
 * only kept from scrolling the page. A key that went down while off (Space at drawing's Done) turns
 * nothing as it comes up (LESE-413.11). Without `hasSpace`, Space is not a page key.
 */
export function usePageKeys(
	isOn: boolean,
	onMove: (move: PageKeyMove) => void,
	direction: Direction = "ltr",
	hasSpace = true,
) {
	const onMoveRef = useRef(onMove);
	onMoveRef.current = onMove;
	useEffect(() => {
		if (!isOn) return;
		const downs = new Set<string>();
		const down = (event: KeyboardEvent) => {
			if ((event.key === " " && !hasSpace) || !pageKeyMove(event, direction)) return;
			event.preventDefault();
			if (!event.repeat) downs.add(event.key);
		};
		const up = (event: KeyboardEvent) => {
			if (!downs.delete(event.key)) return;
			const move = pageKeyMove(event, direction);
			if (move) onMoveRef.current(move);
		};
		window.addEventListener("keydown", down);
		window.addEventListener("keyup", up);
		return () => {
			window.removeEventListener("keydown", down);
			window.removeEventListener("keyup", up);
		};
	}, [isOn, direction, hasSpace]);
}
