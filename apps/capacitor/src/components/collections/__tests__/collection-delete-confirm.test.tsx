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
