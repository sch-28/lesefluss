import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BulkAction } from "../../../services/db/hooks/use-bulk-books";
import type { Series } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";
import { buildLibraryItems, type LibraryItem } from "../sort-filter";
import type { UseLibrarySelection } from "../use-library-selection";

const bulkRun = vi.fn(async (action: BulkAction) => ({
	kind: action.kind,
	succeeded: 1,
	failures: [],
}));

vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useBulkBookActions: () => ({
			run: bulkRun,
			isRunning: false,
			progress: { done: 0, total: 0, current: "" },
		}),
	},
}));
vi.mock("../../../components/toast", () => ({ toast: { success: () => {}, error: () => {} } }));

const { useLibrarySelection } = await import("../use-library-selection");

const a = makeBook({ id: "a", title: "A" });
const b = makeBook({ id: "b", title: "B" });
const c = makeBook({ id: "c", title: "C" });
const books = [a, b, c];
const gifted = { id: "s1", title: "Gifted" } as Series;
const other = { id: "s2", title: "Other" } as Series;
const allSeries = [gifted, other];
// The view shows c before a; b is filtered out.
const visible: LibraryItem[] = buildLibraryItems([c, a], [], new Map(), 0);

let selection: UseLibrarySelection;
function Harness() {
	selection = useLibrarySelection(books, visible, allSeries);
	return null;
}

let view: Rendered | undefined;
beforeEach(async () => {
	bulkRun.mockClear();
	view = await render(<Harness />);
	await act(async () => {
		selection.toggle("a");
		selection.toggle("b");
		selection.toggle("c");
	});
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("useLibrarySelection", () => {
	it("keeps the same books picked after an edit, for the next one", async () => {
		await act(() => selection.run({ kind: "rating", rating: 8 }));
		expect(bulkRun).toHaveBeenCalledTimes(1);
		expect(selection.isSelecting).toBe(true);
		expect(selection.picked.map((b) => b.id)).toEqual(["a", "b", "c"]);
	});

	it("starts an empty selection from the Select button", async () => {
		await act(async () => selection.exit());
		expect(selection.isSelecting).toBe(false);
		await act(async () => selection.start());
		expect(selection.isSelecting).toBe(true);
		expect(selection.picked).toEqual([]);
	});

	it("ends the selection after a delete", async () => {
		await act(() => selection.run({ kind: "delete" }));
		expect(selection.isSelecting).toBe(false);
	});

	it("lists the picked books in the view's order, hidden ones last", () => {
		expect(selection.pickedInView.map((b) => b.id)).toEqual(["c", "a", "b"]);
	});

	it("acts on the one book a shortcut named while nothing is picked", async () => {
		await act(async () => selection.exit());
		await act(() => selection.run({ kind: "rating", rating: 6 }, "c"));
		expect(bulkRun).toHaveBeenCalledWith({ kind: "rating", rating: 6 }, [c], []);
		expect(selection.isSelecting).toBe(false);
	});

	it("keeps acting on the picked books when a shortcut also names one", async () => {
		await act(() => selection.run({ kind: "rating", rating: 6 }, "c"));
		expect(bulkRun).toHaveBeenCalledWith({ kind: "rating", rating: 6 }, [a, b, c], []);
	});

	it("aims a sheet opened for one book at that book until it closes", async () => {
		await act(async () => selection.exit());
		await act(async () => selection.openSheet("add-tags", "a"));
		expect(selection.sheet).toBe("add-tags");
		expect(selection.targets).toEqual([a]);
		await act(async () => selection.closeSheet());
		expect(selection.targets).toEqual([]);
	});

	it("does nothing with neither a pick nor a named book", async () => {
		await act(async () => selection.exit());
		await act(() => selection.run({ kind: "rating", rating: 6 }));
		expect(bulkRun).not.toHaveBeenCalled();
	});

	it("picks a series beside the books without ending selection, and counts it", async () => {
		await act(async () => selection.toggleSeries("s1"));
		expect(selection.isSelecting).toBe(true);
		expect(selection.isSeriesSelected("s1")).toBe(true);
		expect(selection.pickedSeries).toEqual([gifted]);
		expect(selection.pickedCount).toBe(4);
		await act(async () => selection.toggleSeries("s1"));
		expect(selection.isSeriesSelected("s1")).toBe(false);
		expect(selection.isSelecting).toBe(true);
	});

	it("starts selection from a series tap with nothing picked", async () => {
		await act(async () => selection.exit());
		expect(selection.isSelecting).toBe(false);
		await act(async () => selection.toggleSeries("s2"));
		expect(selection.isSelecting).toBe(true);
		expect(selection.picked).toEqual([]);
		expect(selection.pickedSeries).toEqual([other]);
		expect(selection.pickedCount).toBe(1);
	});

	it("Deselect all drops the picked series too", async () => {
		await act(async () => selection.toggleSeries("s1"));
		expect(selection.allVisibleSelected).toBe(true);
		await act(async () => selection.toggleAllVisible());
		expect(selection.pickedSeries).toEqual([]);
		expect(selection.isSelecting).toBe(true);
	});

	it("deletes a picked series with the books, and only on delete", async () => {
		await act(async () => selection.toggleSeries("s1"));
		await act(() => selection.run({ kind: "rating", rating: 8 }));
		expect(bulkRun).toHaveBeenLastCalledWith({ kind: "rating", rating: 8 }, [a, b, c], []);
		await act(() => selection.run({ kind: "delete" }));
		expect(bulkRun).toHaveBeenLastCalledWith({ kind: "delete" }, [a, b, c], [gifted]);
		expect(selection.isSelecting).toBe(false);
	});

	it("deletes a series picked alone", async () => {
		await act(async () => selection.exit());
		await act(async () => selection.toggleSeries("s1"));
		await act(() => selection.run({ kind: "delete" }));
		expect(bulkRun).toHaveBeenLastCalledWith({ kind: "delete" }, [], [gifted]);
	});

	it("forgets picked series when selection ends or starts over", async () => {
		await act(async () => selection.toggleSeries("s1"));
		await act(async () => selection.exit());
		await act(async () => selection.start());
		expect(selection.pickedSeries).toEqual([]);
		await act(async () => selection.toggleSeries("s1"));
		await act(async () => selection.begin("a"));
		expect(selection.pickedSeries).toEqual([]);
	});
});
