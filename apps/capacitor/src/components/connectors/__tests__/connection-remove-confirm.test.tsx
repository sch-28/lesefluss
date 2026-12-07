import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import type { Book } from "@/services/db/schema";
import { click, flush, type Rendered, render } from "@/test/render";

const book = (id: string, over: Partial<Book> = {}) =>
	({
		id,
		deleted: false,
		sourceConnectorId: "c1",
		sourcePath: `comics/${id}.cbz`,
		filePath: null,
		positionUnit: "page",
		...over,
	}) as Book;
let books = [book("s1"), book("s2"), book("d", { filePath: "/f/d.cbz" })];

const removeConnection = vi.fn((_id: string, opts: { onSuccess: () => Promise<void> }) =>
	opts.onSuccess(),
);
const runBulk = vi.fn(async () => ({}));

vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useRemoveConnection: () => ({ mutate: removeConnection }),
		useBulkBookActions: () => ({ run: runBulk }),
		useBooks: () => ({ data: { books, covers: {} } }),
	},
}));
const getBooks = vi.fn(async () => books);
const getListPlaceBookIds = vi.fn(async () => new Set<string>());
vi.mock("@/services/db/queries", () => ({
	queries: { getBooks: () => getBooks(), getListPlaceBookIds: () => getListPlaceBookIds() },
}));
vi.mock("@/pages/library/bulk-summary", async (original) => ({
	...(await original<typeof import("@/pages/library/bulk-summary")>()),
	bulkSummary: () => ({ headline: "", hasFailures: false }),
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
					Remove
				</button>
			</div>
		) : null,
}));

const { ConnectionRemoveConfirm, connectionRemoveText } = await import(
	"../connection-remove-confirm"
);

const nas = { id: "c1", label: "NAS" } as Connection;

let view: Rendered | undefined;
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("removing a connection (LESE-370)", () => {
	const tickBox = () =>
		click(
			view?.container.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement,
		);

	it("counts its books and keeps every one of them by default (LESE-390)", async () => {
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		expect(view.text()).toContain(
			"3 books in your library came from it. 1 downloaded stays; 2 can't open without it. They stay in your library unless you tick the box below.",
		);
		expect(view.text()).toContain("Nothing in your storage changes.");
		const box = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(box?.checked).toBe(false);
		expect(view.text()).toContain("Remove the 2 books not downloaded here, on every device");
		await click(view.getButton("Remove"));
		await flush();
		expect(removeConnection).toHaveBeenCalledWith("c1", expect.anything());
		expect(runBulk).not.toHaveBeenCalled();
	});

	it("removes only the books not downloaded when the box is ticked", async () => {
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		await tickBox();
		await click(view.getButton("Remove"));
		await flush();
		expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [books[0], books[1]]);
	});

	it("keeps a book downloaded after the click", async () => {
		getBooks.mockResolvedValueOnce([books[0], { ...books[1], filePath: "/f/s2.cbz" }, books[2]]);
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		await tickBox();
		await click(view.getButton("Remove"));
		await flush();
		expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [books[0]]);
	});

	it("starts unticked again when opened again", async () => {
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		await tickBox();
		await view.rerender(<ConnectionRemoveConfirm connection={null} onClose={() => {}} />);
		await view.rerender(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		await flush();
		expect(view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(
			false,
		);
	});

	it("offers no box and removes no book when all of them are downloaded", async () => {
		const all = books;
		books = [book("d", { filePath: "/f/d.cbz" })];
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
		await click(view.getButton("Remove"));
		await flush();
		expect(runBulk).not.toHaveBeenCalled();
		books = all;
	});

	it("says nothing about books when none came from it", () => {
		const none = { fromIt: 0, notDownloaded: 0, inLists: 0, copies: 0 };
		expect(connectionRemoveText(none)).not.toContain("book");
		expect(connectionRemoveText({ ...none, fromIt: 2 })).toContain("they are downloaded and stay");
	});

	it("never counts or removes a friend's storage copy; it stays and needs access again (LESE-377)", async () => {
		const all = books;
		const copy = book("cp", {
			sourceConnectorId: null,
			sourcePath: null,
			isCopy: true,
			copyOwnerId: "owen",
			copyConnectorId: "owen-c1",
			copyPath: "comics/cp.cbz",
		});
		books = [copy];
		const received = {
			id: "row-9",
			label: "Owen's comics",
			sharedBy: "owen",
			sharedByConnectorId: "owen-c1",
		} as Connection;
		view = await render(<ConnectionRemoveConfirm connection={received} onClose={() => {}} />);
		expect(view.text()).not.toContain("came from it");
		expect(view.text()).toContain("1 book you read with friends stays and needs access again.");
		expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
		await click(view.getButton("Remove"));
		await flush();
		expect(removeConnection).toHaveBeenCalledWith("row-9", expect.anything());
		expect(runBulk).not.toHaveBeenCalled();
		books = all;
	});

	it("keeps a book that holds a place in a list (LESE-377)", async () => {
		getListPlaceBookIds.mockResolvedValue(new Set(["s1"]));
		try {
			view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
			await flush();
			expect(view.text()).toContain("1 not downloaded is in a list and stays in it.");
			expect(view.text()).toContain("Remove the 1 book not downloaded here, on every device");
			expect(view.text()).toContain(
				"The other 1 stays in your library unless you tick the box below.",
			);
			await tickBox();
			await click(view.getButton("Remove"));
			await flush();
			expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [books[1]]);
		} finally {
			getListPlaceBookIds.mockResolvedValue(new Set());
		}
	});

	it("keeps a list's book when Remove comes before the list places load (LESE-377)", async () => {
		getListPlaceBookIds
			.mockImplementationOnce(() => new Promise<Set<string>>(() => {}))
			.mockResolvedValueOnce(new Set(["s1"]));
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		expect(view.text()).toContain("Remove the 2 books not downloaded here, on every device");
		await tickBox();
		await click(view.getButton("Remove"));
		await flush();
		expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [books[1]]);
	});
});
