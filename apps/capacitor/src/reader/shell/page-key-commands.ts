import type { Command } from "@/commands/registry";
import type { Direction } from "../pages/page-zoom";

type Row = [id: string, title: string, keys: string[]];

const DRAW_ROWS: Row[] = [
	["draw-done", "Finish drawing", ["Escape"]],
	["draw-undo", "Undo stroke", ["Mod+z"]],
	["draw-redo", "Redo stroke", ["Mod+y"]],
];

/** The page reader's own keys (use-page-keys, use-drawing-keys), for the shortcut sheet to list. */
export function pageKeyCommands(on: {
	isOpen: boolean;
	isDrawing: boolean;
	isScroll: boolean;
	direction: Direction;
}): Command[] {
	const [ahead, back] =
		on.direction === "rtl" ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
	const ends: Row[] = [
		["first", "First page", ["Home"]],
		["last", "Last page", ["End"]],
	];
	const drawTurns: Row[] = [
		["next", "Next page", [ahead, "PageDown"]],
		["prev", "Previous page", [back, "PageUp"]],
		...ends,
	];
	const rows: Row[] = on.isDrawing
		? [...DRAW_ROWS, ...(on.isScroll ? [] : drawTurns)]
		: [
				["next", on.isScroll ? "One screen down" : "Next page", [ahead, "PageDown", "Space"]],
				["prev", on.isScroll ? "One screen up" : "Previous page", [back, "PageUp", "Shift+Space"]],
				...ends,
				["zoom-in", "Zoom in", ["Mod++"]],
				["zoom-out", "Zoom out", ["Mod+-"]],
				["zoom-fit", "Back to fit", ["Mod+0"]],
			];
	return rows.map(([id, title, keys]) => ({
		id: `page.${id}`,
		title,
		keys,
		scope: "page",
		isListedOnly: true,
		when: () => on.isOpen,
		run: () => {},
	}));
}
