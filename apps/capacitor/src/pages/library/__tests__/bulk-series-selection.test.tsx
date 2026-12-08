import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book, Series } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import { click, type Rendered, render } from "../../../test/render";
import type { UseLibrarySelection } from "../use-library-selection";

vi.mock("../../../components/action-sheet", () => ({ ActionSheet: () => null }));
vi.mock("../../../components/collections/collection-picker-sheet", () => ({
	CollectionPickerSheet: () => null,
}));
vi.mock("../bulk-rating-sheet", () => ({ default: () => null }));
vi.mock("../bulk-tag-sheet", () => ({ default: () => null }));
vi.mock("../../../components/confirm-dialog", () => ({
	ConfirmDialog: (p: {
		open: boolean;
		title: string;
		description?: string;
		children?: React.ReactNode;
		onConfirm?: () => void;
	}) =>
		p.open ? (
			<div data-testid="confirm">
				<h2>{p.title}</h2>
				<p>{p.description}</p>
				{p.children}
				<button type="button" onClick={p.onConfirm}>
					Delete
				</button>
			</div>
		) : null,
}));

const { default: BulkSheets } = await import("../bulk-sheets");
const { default: BulkActionBar } = await import("../bulk-action-bar");
const { default: SeriesCard } = await import("../series-card");
const { default: SeriesListItem } = await import("../series-list-item");
const { ExpandableTitleList } = await import("../expandable-title-list");

const gifted = { id: "s1", title: "Gifted", author: null, coverImage: null } as Series;
const chapterCounts = new Map([["s1", 143]]);

function fakeSelection(picked: Book[], pickedSeries: Series[]): UseLibrarySelection {
	return {
		isSelecting: true,
		picked,
		pickedInView: picked,
		targets: picked,
		targetsInView: picked,
		pickedSeries,
		pickedCount: picked.length + pickedSeries.length,
		isSelected: () => false,
		isSeriesSelected: () => false,
		toggleSeries: vi.fn(),
		allVisibleSelected: false,
		visibleCount: 3,
		begin: vi.fn(),
		start: vi.fn(),
		exit: vi.fn(),
		toggle: vi.fn(),
		selectRange: vi.fn(),
		toggleAllVisible: vi.fn(),
		drag: { isActive: false, start: vi.fn(), over: vi.fn(), end: vi.fn() },
		sheet: null,
		openSheet: vi.fn(),
		closeSheet: vi.fn(),
		isDeleteOpen: true,
		setDeleteOpen: vi.fn(),
		failure: null,
		dismissFailure: vi.fn(),
		run: vi.fn(async () => {}),
		isRunning: false,
		progress: { done: 0, total: 0, current: "" },
	};
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const books = (count: number) =>
	Array.from({ length: count }, (_, i) => makeBook({ id: `b${i}`, title: `Book ${i}` }));

describe("the delete confirm", () => {
	it("names a lone series with its chapter count", async () => {
		const selection = fakeSelection([], [gifted]);
		view = await render(
			<BulkSheets selection={selection} libraryTags={[]} chapterCounts={chapterCounts} />,
		);
		expect(view.text()).toContain("Delete series?");
		expect(view.text()).toContain('"Gifted" and all its 143 chapters will be removed');
		await click(view.getButton("Delete"));
		expect(selection.run).toHaveBeenCalledWith({ kind: "delete" });
	});

	it("lists a series with its chapters among the books", async () => {
		view = await render(
			<BulkSheets
				selection={fakeSelection(books(2), [gifted])}
				libraryTags={[]}
				chapterCounts={chapterCounts}
			/>,
		);
		expect(view.text()).toContain("Delete 2 books and 1 series?");
		const items = [...view.container.querySelectorAll("li")].map((li) => li.textContent);
		expect(items).toEqual(["Gifted (series, 143 chapters)", "Book 0", "Book 1"]);
	});

	it("opens the rest of a long list in place", async () => {
		view = await render(
			<BulkSheets
				selection={fakeSelection(books(10), [])}
				libraryTags={[]}
				chapterCounts={chapterCounts}
			/>,
		);
		expect(view.container.querySelectorAll("li")).toHaveLength(5);
		await click(view.getButton("and 5 more"));
		expect(view.container.querySelectorAll("li")).toHaveLength(10);
		expect(view.queryButton(/more$/)).toBeNull();
		const list = view.container.querySelector("ul");
		expect(list?.className).toContain("overflow-y-auto");
		expect(document.activeElement).toBe(list);
	});
});

describe("ExpandableTitleList", () => {
	it("shows a short list whole, with no button", async () => {
		view = await render(<ExpandableTitleList lines={["A", "B"]} />);
		expect(view.container.querySelectorAll("li")).toHaveLength(2);
		expect(view.queryButton(/more/)).toBeNull();
	});
});

describe("the bar with a series picked", () => {
	it("leaves only Delete, and says why the rest is off", async () => {
		view = await render(<BulkActionBar selection={fakeSelection(books(1), [gifted])} />);
		expect(view.text()).toContain("2 selected");
		expect(view.text()).toContain("A series can only be deleted");
		for (const name of ["Status", "Collection", "Series", "More bulk actions"]) {
			const button = view.getButton(name);
			expect(button.disabled).toBe(true);
			const reason = document.getElementById(button.getAttribute("aria-describedby") ?? "");
			expect(reason?.textContent).toContain("A series can only be deleted");
		}
		expect(view.getButton("Delete").disabled).toBe(false);
	});

	it("keeps every action on for books only", async () => {
		view = await render(<BulkActionBar selection={fakeSelection(books(1), [])} />);
		expect(view.text()).not.toContain("A series can only be deleted");
		expect(view.getButton("Status").disabled).toBe(false);
	});
});

describe.each([
	["card", SeriesCard],
	["list item", SeriesListItem],
])("a series %s while selecting", (_, Item) => {
	it("toggles on a tap instead of opening", async () => {
		const onOpen = vi.fn();
		const onToggle = vi.fn();
		view = await render(
			<Item
				series={gifted}
				chapterCount={143}
				chapterLengths={undefined}
				onOpen={onOpen}
				onMenu={vi.fn()}
				selectable
				selected
				onToggle={onToggle}
			/>,
		);
		const button = view.getButton("Gifted");
		expect(button.getAttribute("aria-pressed")).toBe("true");
		await click(button);
		expect(onToggle).toHaveBeenCalledTimes(1);
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("opens on a tap outside selection", async () => {
		const onOpen = vi.fn();
		view = await render(
			<Item
				series={gifted}
				chapterCount={143}
				chapterLengths={undefined}
				onOpen={onOpen}
				onMenu={vi.fn()}
			/>,
		);
		await click(view.getButton("Gifted"));
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(view.getButton("Gifted").hasAttribute("aria-pressed")).toBe(false);
	});

	it.each([
		["Ctrl", { ctrlKey: true }],
		["Cmd", { metaKey: true }],
	])("toggles on a %s-click outside selection instead of opening (LESE-405)", async (_key, modifier) => {
		const onOpen = vi.fn();
		const onToggle = vi.fn();
		view = await render(
			<Item
				series={gifted}
				chapterCount={143}
				chapterLengths={undefined}
				onOpen={onOpen}
				onMenu={vi.fn()}
				onToggle={onToggle}
			/>,
		);
		await act(async () => {
			view
				?.getButton("Gifted")
				.dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifier }));
		});
		expect(onToggle).toHaveBeenCalledTimes(1);
		expect(onOpen).not.toHaveBeenCalled();
	});
});
