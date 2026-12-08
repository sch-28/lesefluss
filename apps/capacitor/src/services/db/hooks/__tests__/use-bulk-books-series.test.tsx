import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../../test/render";
import type { Book, Series } from "../../schema";
import { serialKeys } from "../query-keys";
import type { BulkOutcome } from "../use-bulk-books";

const removeBook = vi.hoisted(() => vi.fn(async () => {}));
const removeSerial = vi.hoisted(() => vi.fn(async (_id: string) => {}));
const order = vi.hoisted(() => [] as string[]);

vi.mock("../../../book-import", () => ({
	removeBook: async (book: { id: string }) => {
		order.push(book.id);
		await removeBook();
	},
}));
vi.mock("../../../serial-scrapers", () => ({
	removeSerial: async (id: string) => {
		order.push(id);
		await removeSerial(id);
	},
}));
vi.mock("../../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../queries", () => ({ queries: {} }));

const { bulkBookHooks } = await import("../use-bulk-books");

type Run = ReturnType<typeof bulkBookHooks.useBulkBookActions>["run"];
type Progress = ReturnType<typeof bulkBookHooks.useBulkBookActions>["progress"];
let run: Run;
let progress: Progress;
function Harness() {
	({ run, progress } = bulkBookHooks.useBulkBookActions());
	return null;
}

const dune = { id: "b1", title: "Dune", filePath: null } as unknown as Book;
const gifted = { id: "s1", title: "Gifted" } as Series;
const worm = { id: "s2", title: "Worm" } as Series;

let view: Rendered | undefined;
beforeEach(async () => {
	order.length = 0;
	removeBook.mockClear();
	removeSerial.mockReset();
	removeSerial.mockImplementation(async () => {});
	view = await render(<Harness />);
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("a bulk delete with series", () => {
	it("deletes the books, then each series with its chapters, and counts both", async () => {
		const invalidate = vi.spyOn((view as Rendered).queryClient, "invalidateQueries");
		let outcome: BulkOutcome | undefined;
		await act(async () => {
			outcome = await run({ kind: "delete" }, [dune], [gifted, worm]);
		});
		expect(order).toEqual(["b1", "s1", "s2"]);
		expect(outcome).toEqual({
			kind: "delete",
			succeeded: 3,
			failures: [],
			series: { succeeded: 2, failed: 0 },
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: serialKeys.all });
	});

	it("reports a series that failed by its title", async () => {
		removeSerial.mockImplementation(async (id) => {
			if (id === "s2") throw new Error("db");
		});
		let outcome: BulkOutcome | undefined;
		await act(async () => {
			outcome = await run({ kind: "delete" }, [], [gifted, worm]);
		});
		expect(outcome).toEqual({
			kind: "delete",
			succeeded: 1,
			failures: [{ title: "Worm", reason: "Couldn't delete this series" }],
			series: { succeeded: 1, failed: 1 },
		});
	});

	it("never touches a series on an edit", async () => {
		await act(async () => {
			await run({ kind: "rating", rating: 4 }, [], [gifted]);
		});
		expect(removeSerial).not.toHaveBeenCalled();
	});

	it("counts books and series in one progress while a mixed delete runs (LESE-405)", async () => {
		let release!: () => void;
		removeSerial.mockImplementation(
			(id) =>
				new Promise<void>((resolve) => {
					if (id === "s1") release = resolve;
					else resolve();
				}),
		);
		let running!: Promise<BulkOutcome>;
		await act(async () => {
			running = run({ kind: "delete" }, [dune], [gifted, worm]);
		});
		await vi.waitFor(() => expect(removeSerial).toHaveBeenCalledWith("s1"));
		expect(progress).toMatchObject({ done: 1, total: 3, current: "Gifted" });
		await act(async () => {
			release();
			await running;
		});
	});
});
