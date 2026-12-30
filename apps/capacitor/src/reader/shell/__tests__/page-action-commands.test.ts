import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { pageActionCommands } from "../page-action-commands";

const row = (id: string, word: number, label: string | null = null) =>
	({ id, word, label, firstLine: `Page ${word}` }) as unknown as BookmarkRow;

function setup(over: Partial<Parameters<typeof pageActionCommands>[0]> = {}) {
	const input = {
		isFree: () => true,
		open: vi.fn(),
		hasContents: true,
		chapters: [],
		bookmarks: { rows: [row("a", 100), row("b", 900, "The map")] },
		goToWord: vi.fn(),
		shownEnd: 199,
		openBookDetails: vi.fn(),
		...over,
		fullscreen: { isOn: true, toggle: vi.fn(), exit: vi.fn() },
	};
	const commands = pageActionCommands(input);
	const press = (key: string, mods: KeyboardEventInit = {}) =>
		dispatchCommandKey(
			new KeyboardEvent("keydown", { key, cancelable: true, ...mods }),
			commands.filter((c) => c.when?.() ?? true),
		);
	return { input, commands, press };
}

afterEach(() => document.body.replaceChildren());

describe("the reader actions on pages (LESE-440.1)", () => {
	it("Shift+B goes to the first bookmark past the shown pages, then round to the first", () => {
		const first = setup();
		first.press("B", { shiftKey: true });
		expect(first.input.goToWord).toHaveBeenCalledWith(900);
		const last = setup({ shownEnd: 999 });
		last.press("B", { shiftKey: true });
		expect(last.input.goToWord).toHaveBeenCalledWith(100);
	});

	it("lists a jump per bookmark by its label or first line", () => {
		const { input, commands } = setup();
		const titles = commands.map((c) => c.title);
		expect(titles).toContain("Go to bookmark: Page 100");
		commands.find((c) => c.title === "Go to bookmark: The map")?.run();
		expect(input.goToWord).toHaveBeenCalledWith(900);
	});

	it("Escape closes a selection on the page before it leaves fullscreen", () => {
		const { input, press } = setup();
		const bar = document.createElement("div");
		bar.dataset.selectionBar = "";
		document.body.append(bar);
		press("Escape");
		expect(input.fullscreen.exit).not.toHaveBeenCalled();
		bar.remove();
		press("Escape");
		expect(input.fullscreen.exit).toHaveBeenCalledOnce();
	});

	it("offers no Contents where nothing is listed", () => {
		const { input, press } = setup({ hasContents: false });
		press("c");
		expect(input.open).not.toHaveBeenCalled();
	});

	it("no key acts while a sheet or the drawing holds them", () => {
		const { input, press } = setup({ isFree: () => false });
		for (const key of ["a", "c", "f", "Escape"]) press(key);
		press("B", { shiftKey: true });
		expect(input.open).not.toHaveBeenCalled();
		expect(input.goToWord).not.toHaveBeenCalled();
		expect(input.fullscreen.toggle).not.toHaveBeenCalled();
		expect(input.fullscreen.exit).not.toHaveBeenCalled();
	});
});
