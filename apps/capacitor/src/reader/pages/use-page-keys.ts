import { useEffect, useRef } from "react";
import { hasOpenOverlay, isControlTarget, isTypingTarget } from "@/commands/guard";

export type PageKeyMove = { by: 1 | -1 } | { to: "first" | "last" };

const MOVES: Record<string, PageKeyMove> = {
	ArrowRight: { by: 1 },
	ArrowLeft: { by: -1 },
	PageDown: { by: 1 },
	PageUp: { by: -1 },
	" ": { by: 1 },
	Home: { to: "first" },
	End: { to: "last" },
};

/** The move `event` asks for, or null when it is meant for a control or carries a modifier. */
export function pageKeyMove(event: KeyboardEvent): PageKeyMove | null {
	if (event.altKey || event.ctrlKey || event.metaKey) return null;
	const move = MOVES[event.key];
	if (!move) return null;
	const target = event.target instanceof Element ? event.target : null;
	if (isTypingTarget(target) || isControlTarget(target) || hasOpenOverlay()) return null;
	if (!event.shiftKey) return move;
	return event.key === " " ? { by: -1 } : null;
}

/**
 * The page keys, acted on as the key comes up, so a held key turns once; the key
 * going down is only kept from scrolling the page.
 */
export function usePageKeys(isOn: boolean, onMove: (move: PageKeyMove) => void) {
	const onMoveRef = useRef(onMove);
	onMoveRef.current = onMove;
	useEffect(() => {
		if (!isOn) return;
		const down = (event: KeyboardEvent) => {
			if (pageKeyMove(event)) event.preventDefault();
		};
		const up = (event: KeyboardEvent) => {
			const move = pageKeyMove(event);
			if (move) onMoveRef.current(move);
		};
		window.addEventListener("keydown", down);
		window.addEventListener("keyup", up);
		return () => {
			window.removeEventListener("keydown", down);
			window.removeEventListener("keyup", up);
		};
	}, [isOn]);
}
