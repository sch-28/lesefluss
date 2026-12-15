import { hasOpenOverlay, isControlTarget, isTappedSlider, isTypingTarget } from "@/commands/guard";
import type { Direction } from "./page-zoom";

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

const MIRRORED: Record<string, string> = { ArrowRight: "ArrowLeft", ArrowLeft: "ArrowRight" };

/**
 * The move `event` asks for, or null when it is meant for a control or carries a modifier.
 * Right to left, the arrows point the way the pages go; Space and Page Down stay forward.
 */
export function pageKeyMove(
	event: KeyboardEvent,
	direction: Direction = "ltr",
): PageKeyMove | null {
	if (event.altKey || event.ctrlKey || event.metaKey) return null;
	const move = MOVES[direction === "rtl" ? (MIRRORED[event.key] ?? event.key) : event.key];
	if (!move) return null;
	const target = event.target instanceof Element ? event.target : null;
	if (isTypingTarget(target) || hasOpenOverlay()) return null;
	if (isControlTarget(target) && !isTappedSlider(target)) return null;
	if (!event.shiftKey) return move;
	return event.key === " " ? { by: -1 } : null;
}
