import { describe, expect, it } from "vitest";
import { matchesKey } from "@/commands/keys";
import { type PageKeyMove, pageKeyMove } from "../pages/page-key-move";
import { pageZoomKey } from "../pages/page-zoom-store";
import { pageKeyCommands } from "../shell/page-key-commands";

const press = (key: string, mods: KeyboardEventInit = {}) =>
	new KeyboardEvent("keydown", { key, ...mods });
const listed = (event: KeyboardEvent, direction: "ltr" | "rtl") =>
	pageKeyCommands({ isOpen: true, isDrawing: false, isScroll: false, direction }).find((c) =>
		c.keys?.some((key) => matchesKey(event, key)),
	)?.id;
const idOf = (move: PageKeyMove | null) =>
	move && ("by" in move ? (move.by === 1 ? "page.next" : "page.prev") : `page.${move.to}`);

describe("the page reader's keys in the shortcut sheet (LESE-432.11)", () => {
	it.each(["ltr", "rtl"] as const)("%s: every key is listed as the move it makes", (direction) => {
		const events = ["ArrowRight", "ArrowLeft", "PageDown", "PageUp", " ", "Home", "End"].map((k) =>
			press(k),
		);
		for (const event of events)
			expect(listed(event, direction), event.key).toBe(idOf(pageKeyMove(event, direction)));
		expect(pageKeyMove(press(" ", { shiftKey: true }), direction)).toEqual({ by: -1 });
	});

	it("lists the zoom keys", () => {
		for (const [key, id] of [
			["+", "in"],
			["-", "out"],
			["0", "fit"],
		]) {
			const event = press(key, { ctrlKey: true });
			expect(pageZoomKey(event)).not.toBeNull();
			expect(listed(event, "ltr")).toBe(`page.zoom-${id}`);
		}
	});

	it("while drawing lists the drawing keys, and the turns in Page view", () => {
		const titles = (isScroll: boolean) =>
			pageKeyCommands({ isOpen: true, isDrawing: true, isScroll, direction: "ltr" }).map(
				(c) => c.title,
			);
		const draws = ["Finish drawing", "Undo stroke", "Redo stroke"];
		expect(titles(true)).toEqual(draws);
		expect(titles(false)).toEqual([
			...draws,
			"Next page",
			"Previous page",
			"First page",
			"Last page",
		]);
	});
});
