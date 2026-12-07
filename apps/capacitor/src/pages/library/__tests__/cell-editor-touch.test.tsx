import { MENU_ROW } from "@lesefluss/ui/dropdown-menu";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { click, type Rendered, render } from "../../../test/render";
import { CellEditor, type EditableColumnId } from "../cell-editors";

let view: Rendered | undefined;
afterEach(() => view?.unmount());

async function open(columnId: EditableColumnId) {
	view = await render(
		<CellEditor
			columnId={columnId}
			label={columnId}
			book={makeBook({ title: "Dune", tags: JSON.stringify(["Classic"]) })}
			text=""
			libraryTags={["Fantasy", "Sci-fi"]}
			onEdit={vi.fn()}
			onModifiedClick={vi.fn()}
		/>,
	);
	await click(view.getButton(`Edit ${columnId} of Dune`));
}

const optionClasses = (names: string[]) =>
	names.map(
		(name) =>
			[...document.querySelectorAll<HTMLButtonElement>("button")].find(
				(b) => b.textContent === name,
			)?.className ?? "",
	);

describe("cell editor pickers on touch", () => {
	it("gives each tag option the 44px touch row and clears the input's hit pad off the first", async () => {
		await open("tags");
		for (const cls of optionClasses(["Classic", "Fantasy", "Sci-fi"])) {
			for (const part of MENU_ROW.split(" ")) expect(cls).toContain(part);
		}
		const pad = document.querySelector('[data-slot="input-hit-area"]');
		expect(pad?.className).toContain("pointer-coarse:-my-1.5");
		// The pad reaches 6px below the input; an 8px gap keeps it off the first option.
		expect(pad?.parentElement?.className).toContain("pointer-coarse:gap-2");
	});

	it("gives each status option the 44px touch row", async () => {
		await open("status");
		for (const cls of optionClasses(["Reading", "Clear status"])) {
			expect(cls).toContain("pointer-coarse:min-h-11");
		}
	});
});
