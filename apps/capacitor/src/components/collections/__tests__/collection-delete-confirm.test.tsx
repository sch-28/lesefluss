import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionWithCount } from "../../../services/db/queries/collections";
import type { Book } from "../../../services/db/schema";
import { click, flush, type Rendered, render } from "../../../test/render";

const removeCollection = vi.fn();
const runBulk = vi.fn(async (_action: unknown, books: Book[]) => ({
	done: books.map((b) => b.id),
	failed: [],
}));
const getCollectionBookIds = vi.fn(async () => ["b1", "b2"]);
const getBooks = vi.fn(async () => [{ id: "b1" }, { id: "b2" }, { id: "b3" }] as Book[]);

vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useDeleteCollection: () => ({ mutate: removeCollection }),
		useBulkBookActions: () => ({ run: runBulk }),
	},
}));
vi.mock("../../../services/db/queries", () => ({ queries: { getCollectionBookIds, getBooks } }));
vi.mock("../../../pages/library/bulk-summary", async (original) => ({
	...(await original<typeof import("../../../pages/library/bulk-summary")>()),
	bulkSummary: () => ({ headline: "2 books deleted", hasFailures: false }),
}));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../confirm-dialog", () => ({
	ConfirmDialog: (p: {
		open: boolean;
		description?: string;
		children?: ReactNode;
		onConfirm: () => void;
	}) =>
		p.open ? (
			<div>
				<p>{p.description}</p>
				{p.children}
				<button type="button" onClick={p.onConfirm}>
					Delete
				</button>
			</div>
		) : null,
}));

const { withoutBeingDeleted } = await import("../../../services/db/hooks/books-being-deleted");
const { CollectionDeleteConfirm, collectionDeleteText } = await import(
	"../collection-delete-confirm"
);

const fantasy = { id: "c1", name: "Fantasy", seriesKey: null, bookCount: 2 } as CollectionWithCount;

let view: Rendered | undefined;
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("deleting a collection (LESE-370)", () => {
	it("keeps its books by default and says so", async () => {
		const onDeleted = vi.fn();
		view = await render(
			<CollectionDeleteConfirm collection={fantasy} onClose={() => {}} onDeleted={onDeleted} />,
		);
		const box = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(box?.checked).toBe(false);
		expect(view.text()).toContain("Also delete its 2 books");
		expect(view.text()).toContain("Its books stay in your library.");
		await click(view.getButton("Delete"));
		expect(removeCollection).toHaveBeenCalledWith("c1");
		expect(onDeleted).toHaveBeenCalledWith("c1");
		expect(runBulk).not.toHaveBeenCalled();
	});

	it("deletes its books the way a book delete does when ticked, read before the collection goes", async () => {
		view = await render(<CollectionDeleteConfirm collection={fantasy} onClose={() => {}} />);
		const box = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
		await click(box as HTMLInputElement);
		expect(view.text()).toContain("Files in your storage stay.");
		await click(view.getButton("Delete"));
		await flush();
		expect(getCollectionBookIds.mock.invocationCallOrder[0]).toBeLessThan(
			removeCollection.mock.invocationCallOrder[0],
		);
		expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [{ id: "b1" }, { id: "b2" }]);
	});

	it("drops its books from the library list before the collection goes, so they never show loose (LESE-426)", async () => {
		let finishRun: (v: unknown) => void = () => {};
		runBulk.mockImplementationOnce(() => new Promise((resolve) => (finishRun = resolve)) as never);
		view = await render(<CollectionDeleteConfirm collection={fantasy} onClose={() => {}} />);
		const books = [{ id: "b1" }, { id: "b2" }, { id: "b3" }] as Book[];
		view.queryClient.setQueryData(["books"], { books, covers: {} });
		let shownWhenRemoved: string[] = [];
		removeCollection.mockImplementationOnce(() => {
			const data = view?.queryClient.getQueryData<{ books: Book[] }>(["books"]);
			shownWhenRemoved = data?.books.map((b) => b.id) ?? [];
		});
		await click(
			view.container.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement,
		);
		await click(view.getButton("Delete"));
		await flush();
		expect(shownWhenRemoved).toEqual(["b3"]);
		expect(
			view.queryClient.getQueryData<{ books: Book[] }>(["books"])?.books.map((b) => b.id),
		).toEqual(["b3"]);
		finishRun({ done: [], failed: [] });
		await flush();
	});

	it("keeps its books out of a library reload while they are still being deleted, then lets the list refresh (LESE-426)", async () => {
		let finishRun: (v: unknown) => void = () => {};
		runBulk.mockImplementationOnce(() => new Promise((resolve) => (finishRun = resolve)) as never);
		view = await render(<CollectionDeleteConfirm collection={fantasy} onClose={() => {}} />);
		const all = [{ id: "b1" }, { id: "b2" }, { id: "b3" }];
		await click(
			view.container.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement,
		);
		await click(view.getButton("Delete"));
		await flush();
		// The library reloads its list when it opens, mid-delete.
		expect(withoutBeingDeleted(all).map((b) => b.id)).toEqual(["b3"]);
		const invalidate = vi.spyOn(view.queryClient, "invalidateQueries");
		finishRun({ done: [], failed: [] });
		await flush();
		expect(withoutBeingDeleted(all).map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ["books"] });
	});

	it("leaves the library list alone when its books stay (LESE-426)", async () => {
		view = await render(<CollectionDeleteConfirm collection={fantasy} onClose={() => {}} />);
		const books = [{ id: "b1" }, { id: "b2" }] as Book[];
		view.queryClient.setQueryData(["books"], { books, covers: {} });
		await click(view.getButton("Delete"));
		await flush();
		expect(view.queryClient.getQueryData<{ books: Book[] }>(["books"])?.books).toBe(books);
		expect(withoutBeingDeleted(books)).toBe(books);
	});

	it("offers no box for an empty collection, and warns a series won't come back", async () => {
		view = await render(
			<CollectionDeleteConfirm collection={{ ...fantasy, bookCount: 0 }} onClose={() => {}} />,
		);
		expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
		expect(collectionDeleteText({ ...fantasy, seriesKey: "k" }, false)).toContain(
			"new imports will not bring it back",
		);
	});
});
