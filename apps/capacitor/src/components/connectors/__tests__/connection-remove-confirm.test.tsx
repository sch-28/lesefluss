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
vi.mock("@/services/db/queries", () => ({ queries: { getBooks: () => getBooks() } }));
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
	it("counts its books and removes only those not downloaded, by default", async () => {
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		expect(view.text()).toContain(
			"3 books in your library came from it. 1 downloaded stays; 2 can't open without it.",
		);
		expect(view.text()).toContain("Nothing in your storage changes.");
		const box = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(box?.checked).toBe(true);
		expect(view.text()).toContain("Remove the 2 books not downloaded here, on every device");
		await click(view.getButton("Remove"));
		await flush();
		expect(removeConnection).toHaveBeenCalledWith("c1", expect.anything());
		expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [books[0], books[1]]);
	});

	it("keeps a book downloaded after the click", async () => {
		getBooks.mockResolvedValueOnce([books[0], { ...books[1], filePath: "/f/s2.cbz" }, books[2]]);
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		await click(view.getButton("Remove"));
		await flush();
		expect(runBulk).toHaveBeenCalledWith({ kind: "delete" }, [books[0]]);
	});

	it("keeps every book when the box is cleared", async () => {
		view = await render(<ConnectionRemoveConfirm connection={nas} onClose={() => {}} />);
		await click(
			view.container.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement,
		);
		await click(view.getButton("Remove"));
		expect(removeConnection).toHaveBeenCalled();
		expect(runBulk).not.toHaveBeenCalled();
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
		expect(connectionRemoveText(0, 0)).not.toContain("book");
		expect(connectionRemoveText(2, 0)).toContain("they are downloaded and stay");
	});
});
