import { MENU_ROW } from "@lesefluss/ui/dropdown-menu";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";
import SelectionPopover from "../selection-popover";

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("SelectionPopover", () => {
	it("draws each option as the shared menu row, 44px tall on touch", async () => {
		view = await render(
			<SelectionPopover
				open
				trigger={<button type="button">Sort</button>}
				sections={[
					{
						heading: "Sort by",
						options: ["title", "author"] as const,
						labels: { title: "Title", author: "Author" },
						selected: "title",
						onSelect: vi.fn(),
					},
				]}
			/>,
		);
		const rows = [...document.querySelectorAll<HTMLButtonElement>("[data-section] button")];
		expect(rows.map((r) => r.textContent)).toEqual(["Title", "Author"]);
		expect(MENU_ROW).toContain("pointer-coarse:min-h-11");
		for (const row of rows) {
			for (const part of MENU_ROW.split(" ")) expect(row.className).toContain(part);
		}
	});
});
