import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	getBook: vi.fn(),
	getBookContent: vi.fn(async () => "text"),
	loadBookWordIndex: vi.fn(async () => null),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/pages/reader", () => ({ default: () => null }));
vi.mock("@/pages/library/book-actions/use-book-actions", () => ({ useBookActions: () => ({}) }));
vi.mock("@/services/use-book-reader", () => ({ useBookReader: () => null }));

const { Route } = await import("@/routes/tabs/reader.$id");
const { queryClient } = await import("@/services/query-client");
const { bookKeys } = await import("@/services/db/hooks/query-keys");
const { PAGE_BOOK_FORMAT } = await import("@/services/page-books");

const row = (id: string, fileFormat: string) => ({ id, fileFormat });

async function load(id: string) {
	(Route.options.loader as (ctx: { params: { id: string } }) => void)({ params: { id } });
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

afterEach(() => {
	queryClient.clear();
	vi.clearAllMocks();
});

describe("the reader route's loader", () => {
	it.each([
		["cached", true],
		["read first", false],
	])("prefetches a text book's content and word index (row %s)", async (_, cached) => {
		const book = row("text-book", "epub");
		if (cached) queryClient.setQueryData(bookKeys.detail(book.id), book);
		db.getBook.mockResolvedValue(book);
		await load(book.id);
		expect(db.getBookContent).toHaveBeenCalledWith(book.id);
		expect(db.loadBookWordIndex).toHaveBeenCalledWith(book.id);
	});

	it.each([
		["cached", true],
		["read first", false],
	])("loads no text for a page book (row %s)", async (_, cached) => {
		const book = row("page-book", PAGE_BOOK_FORMAT);
		if (cached) queryClient.setQueryData(bookKeys.detail(book.id), book);
		db.getBook.mockResolvedValue(book);
		await load(book.id);
		if (!cached) expect(db.getBook).toHaveBeenCalledWith(book.id);
		expect(db.getBookContent).not.toHaveBeenCalled();
		expect(db.loadBookWordIndex).not.toHaveBeenCalled();
	});
});
