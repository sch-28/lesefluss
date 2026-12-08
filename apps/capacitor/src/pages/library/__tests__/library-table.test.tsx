import { parseBookTags } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Series } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import { flush, type Rendered, render } from "../../../test/render";
import {
	applyLibraryView,
	buildCollectionCards,
	buildLibraryItems,
	type LibraryItem,
	type SortState,
} from "../sort-filter";
import { type CellContext, type ColumnId, columnsOf } from "../table-columns";

vi.mock("virtua", () => ({
	Virtualizer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { default: LibraryTable } = await import("../library-table");

const books = [
	makeBook({ id: "a", title: "Alpha", rating: 2 }),
	makeBook({ id: "b", title: "Beta" }),
	makeBook({ id: "c", title: "Gamma" }),
	makeBook({ id: "d", title: "Delta" }),
];
const ctx: CellContext = {
	seriesMemberships: new Map(),
	collections: new Map(),
};

let rendered: Rendered;
afterEach(() => rendered.unmount());

async function mount(
	opts: {
		sort?: Partial<SortState>;
		isSelecting?: boolean;
		columns?: ColumnId[];
		extra?: LibraryItem[];
		inCollection?: ReadonlyMap<string, string>;
	} = {},
) {
	const { isSelecting = false, columns = ["title", "author", "words"] } = opts;
	const sort: SortState = {
		sortBy: "title",
		reversed: false,
		thenBy: null,
		thenReversed: false,
		...opts.sort,
	};
	const items = applyLibraryView(
		[...buildLibraryItems(books, [], new Map()), ...(opts.extra ?? [])],
		{
			filter: {},
			...sort,
		},
	);
	const calls = {
		toggle: vi.fn(),
		selectRange: vi.fn(),
		open: vi.fn(),
		menu: vi.fn(),
		sort: vi.fn(),
		edit: vi.fn(),
		move: vi.fn(),
		openCollection: vi.fn(),
		openSeries: vi.fn(),
		toggleSeries: vi.fn(),
	};
	rendered = await render(
		<LibraryTable
			items={items}
			columns={columnsOf(columns)}
			ctx={ctx}
			sort={sort}
			onHeaderSort={calls.sort}
			onEditBook={(book, action) => calls.edit(book.id, action)}
			onMoveColumn={calls.move}
			libraryTags={["fantasy"]}
			selection={{
				isSelecting,
				isSelected: (id) => id === "b",
				toggle: calls.toggle,
				selectRange: calls.selectRange,
				isSeriesSelected: (id) => id === "s2",
				toggleSeries: calls.toggleSeries,
			}}
			onOpenBook={(book) => calls.open(book.id)}
			onOpenSeries={(s) => calls.openSeries(s.id)}
			onBookMenu={(book) => calls.menu(book.id)}
			onSeriesMenu={() => {}}
			onOpenCollection={calls.openCollection}
			onCollectionMenu={() => {}}
			inCollection={opts.inCollection}
			draggable={false}
		/>,
	);
	await flush();
	return calls;
}

const row = (id: string) =>
	rendered.container.querySelector<HTMLElement>(`[data-book-id="${id}"]`) as HTMLElement;

function clickRow(id: string, init: MouseEventInit = {}) {
	act(() => {
		row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
	});
}

describe("LibraryTable", () => {
	it("shows a card collection as one row with its read count, which opens the collection", async () => {
		const [card] = buildCollectionCards(
			[
				{
					id: "col",
					name: "Discworld",
					sortOrder: 0,
					ordered: true,
					seriesKey: null,
					view: null,
					display: "card",
					description: null,
					coverBookId: null,
					coverImage: null,
					sourceConnectorId: null,
					sourcePath: null,
					watched: false,
					deleted: false,
					createdAt: 1,
					updatedAt: 1,
					bookCount: 2,
				},
			],
			new Map([["col", [makeBook({ id: "x", status: "finished" }), makeBook({ id: "y" })]]]),
		);
		const calls = await mount({ columns: ["title", "author", "progress"], extra: [card] });
		const cardRow = [
			...rendered.container.querySelectorAll<HTMLElement>("[role=row], button"),
		].find((el) => el.textContent?.includes("Discworld")) as HTMLElement;
		expect(cardRow.textContent).toContain("2 books");
		expect(cardRow.textContent).toContain("1 / 2");
		expect(cardRow.querySelector("[data-book-id]")).toBeNull();
		act(() => cardRow.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		expect(calls.openCollection).toHaveBeenCalledWith("col");
	});

	it("names the card collection a book is in beside its title (AC-4)", async () => {
		await mount({ inCollection: new Map([["b", "In Discworld #4"]]) });
		expect(row("b").textContent).toContain("In Discworld #4");
		expect(row("a").textContent).not.toContain("In ");
	});

	it("lists the rows in the view's order and marks the sorted header", async () => {
		await mount({ sort: { reversed: true } });
		const ids = [...rendered.container.querySelectorAll<HTMLElement>("[data-book-id]")].map(
			(r) => r.dataset.bookId,
		);
		expect(ids).toEqual(["c", "d", "b", "a"]);
		expect(rendered.queryButton("Title, sorted descending")).not.toBeNull();
		expect(rendered.queryButton("Sort by Author")).not.toBeNull();
		expect(row("b").dataset.selected).toBe("true");
	});

	it("sorts by a header click", async () => {
		const calls = await mount();
		await act(async () => rendered.getButton("Sort by Words").click());
		expect(calls.sort).toHaveBeenCalledWith("words", false);
		act(() => {
			rendered
				.getButton("Sort by Author")
				.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
		});
		expect(calls.sort).toHaveBeenLastCalledWith("author", true);
	});

	it("shows both sorts' rank and direction", async () => {
		await mount({ sort: { thenBy: "author", thenReversed: true } });
		expect(rendered.queryButton("Title, sorted ascending, sort 1")).not.toBeNull();
		expect(rendered.queryButton("Author, sorted descending, sort 2")).not.toBeNull();
		expect(rendered.queryButton("Sort by Words")).not.toBeNull();
	});

	it("rates in place without opening the book, and Esc leaves the rating", async () => {
		const calls = await mount({ columns: ["title", "rating"] });
		await act(async () => rendered.getButton("Edit rating of Alpha").click());
		await act(async () => rendered.getButton("Rate 4 stars").click());
		expect(calls.edit).toHaveBeenCalledWith("a", { kind: "rating", rating: 8 });
		expect(calls.open).not.toHaveBeenCalled();
		expect(rendered.queryButton("Rate 4 stars")).toBeNull();

		await act(async () => rendered.getButton("Edit rating of Alpha").click());
		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(rendered.queryButton("Rate 4 stars")).toBeNull();
		expect(calls.edit).toHaveBeenCalledTimes(1);
	});

	it("picks a status in place", async () => {
		const calls = await mount({ columns: ["title", "status"] });
		await act(async () => rendered.getButton("Edit status of Beta").click());
		await flush();
		const finished = [...document.body.querySelectorAll("button")].find(
			(b) => b.textContent?.trim() === "Finished",
		);
		expect(finished).toBeDefined();
		await act(async () => finished?.click());
		expect(calls.edit).toHaveBeenCalledWith("b", { kind: "status", status: "finished" });
		expect(calls.open).not.toHaveBeenCalled();
	});

	it("adds and removes a tag in place, applied to the fresh book, and stays open", async () => {
		const calls = await mount({ columns: ["title", "tags"] });
		await act(async () => rendered.getButton("Edit tags of Alpha").click());
		await flush();
		const fantasy = () =>
			[...document.body.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === "fantasy",
			);
		await act(async () => fantasy()?.click());
		expect(fantasy()?.getAttribute("aria-pressed")).toBe("true");
		await act(async () => fantasy()?.click());
		expect(fantasy()?.getAttribute("aria-pressed")).toBe("false");

		const [[addId, add], [, remove]] = calls.edit.mock.calls;
		expect(addId).toBe("a");
		const added = add.patch({ tags: null });
		expect(added.kind === "write" && parseBookTags(added.tags)).toEqual(["fantasy"]);
		const removed = remove.patch({ tags: added.kind === "write" ? added.tags : null });
		expect(removed.kind === "write" && parseBookTags(removed.tags)).toEqual([]);
		expect(calls.open).not.toHaveBeenCalled();
	});

	it("selects the row on a Ctrl, Cmd or Shift click on an editable cell, without editing", async () => {
		const calls = await mount({ columns: ["title", "rating", "status", "tags"] });
		const modifiedClick = (label: string, init: MouseEventInit) =>
			act(() => {
				rendered
					.getButton(label)
					.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
			});
		modifiedClick("Edit rating of Alpha", { ctrlKey: true });
		modifiedClick("Edit status of Gamma", { metaKey: true });
		modifiedClick("Edit tags of Delta", { shiftKey: true });
		await flush();
		expect(calls.toggle.mock.calls).toEqual([["a"], ["c"]]);
		expect(calls.selectRange).toHaveBeenCalledWith("d");
		expect(rendered.queryButton("Rate 4 stars")).toBeNull();
		const statusOption = [...document.body.querySelectorAll("button")].find(
			(b) => b.textContent?.trim() === "Finished",
		);
		expect(statusOption).toBeUndefined();
		expect(document.body.querySelector('[role="dialog"]')).toBeNull();
		expect(calls.edit).not.toHaveBeenCalled();
		expect(calls.open).not.toHaveBeenCalled();
	});

	it("does not edit cells while selecting", async () => {
		await mount({ columns: ["title", "rating"], isSelecting: true });
		expect(rendered.queryButton("Edit rating of Alpha")).toBeNull();
	});

	it("reorders by dragging a header, with a marker where it lands", async () => {
		const calls = await mount();
		const header = (id: string) =>
			rendered.container.querySelector(`[data-column="${id}"]`) as HTMLElement;
		const fire = (el: HTMLElement, type: string) =>
			act(() => {
				el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
			});
		expect(header("title").getAttribute("draggable")).toBe("false");
		fire(header("words"), "dragstart");
		fire(header("author"), "dragover");
		expect(rendered.container.querySelector('[data-testid="column-drop-marker"]')).not.toBeNull();
		fire(header("author"), "drop");
		expect(calls.move).toHaveBeenCalledWith("words", 1);
		expect(rendered.container.querySelector('[data-testid="column-drop-marker"]')).toBeNull();
	});

	it("opens on a plain click, toggles on Ctrl or Cmd, selects a run on Shift", async () => {
		const calls = await mount();
		clickRow("a");
		expect(calls.open).toHaveBeenCalledWith("a");
		clickRow("c", { ctrlKey: true });
		clickRow("d", { metaKey: true });
		expect(calls.toggle.mock.calls).toEqual([["c"], ["d"]]);
		clickRow("d", { shiftKey: true });
		expect(calls.selectRange).toHaveBeenCalledWith("d");
		expect(calls.open).toHaveBeenCalledTimes(1);
	});

	it("toggles on a plain click while selecting, and opens the menu on right-click", async () => {
		const calls = await mount({ isSelecting: true });
		clickRow("a");
		expect(calls.toggle).toHaveBeenCalledWith("a");
		expect(calls.open).not.toHaveBeenCalled();
		act(() => {
			row("c").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		});
		expect(calls.menu).toHaveBeenCalledWith("c");
	});

	it("selects a series row while selecting, and opens it otherwise", async () => {
		const serial = (id: string) =>
			({ id, title: `Serial ${id}`, author: null, coverImage: null }) as Series;
		const extra = buildLibraryItems([], [serial("s1"), serial("s2")], new Map());
		const seriesRow = (id: string) =>
			rendered.container
				.querySelector(`button[aria-label="Serial ${id}"]`)
				?.closest("[data-table-row]") as HTMLElement;

		let calls = await mount({ isSelecting: true, extra });
		const button = seriesRow("s1").querySelector("button") as HTMLElement;
		act(() => button.click());
		expect(calls.toggleSeries).toHaveBeenCalledWith("s1");
		expect(calls.openSeries).not.toHaveBeenCalled();
		expect(seriesRow("s1").className).not.toContain("pointer-events-none");
		const box = seriesRow("s2").querySelector<HTMLInputElement>("input[type=checkbox]");
		expect(box?.checked).toBe(true);
		expect(seriesRow("s2").querySelector("button")?.getAttribute("aria-pressed")).toBe("true");

		rendered.unmount();
		calls = await mount({ extra });
		act(() => (seriesRow("s1").querySelector("button") as HTMLElement).click());
		expect(calls.openSeries).toHaveBeenCalledWith("s1");
		expect(calls.toggleSeries).not.toHaveBeenCalled();
	});

	it("toggles a series row on Ctrl or Cmd-click and on its checkbox outside selection (LESE-405)", async () => {
		const serial = (id: string) =>
			({ id, title: `Serial ${id}`, author: null, coverImage: null }) as Series;
		const calls = await mount({ extra: buildLibraryItems([], [serial("s1")], new Map()) });
		const seriesButton = rendered.container.querySelector(
			'button[aria-label="Serial s1"]',
		) as HTMLElement;
		for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
			act(() => {
				seriesButton.dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifier }));
			});
		}
		const box = seriesButton
			.closest("[data-table-row]")
			?.querySelector<HTMLInputElement>("input[type=checkbox]");
		act(() => box?.click());
		expect(calls.toggleSeries.mock.calls).toEqual([["s1"], ["s1"], ["s1"]]);
		expect(calls.openSeries).not.toHaveBeenCalled();
	});
});
