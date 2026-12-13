import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	getBook: vi.fn(),
	getBookContent: vi.fn(async () => "text"),
	loadBookWordIndex: vi.fn(async () => null),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/pages/library/book-actions/use-book-actions", () => ({ useBookActions: () => ({}) }));
vi.mock("@/reader/shell/reader-shell", () => ({ default: () => null }));
const { Route } = await import("@/routes/tabs/reader.$id");
const { queryClient } = await import("@/services/query-client");
const { bookKeys } = await import("@/services/db/hooks/query-keys");

const row = (id: string, positionUnit: string) => ({ id, fileFormat: "pdf", positionUnit });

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
		const book = row("text-book", "word");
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
		const book = row("page-book", "page");
		if (cached) queryClient.setQueryData(bookKeys.detail(book.id), book);
		db.getBook.mockResolvedValue(book);
		await load(book.id);
		if (!cached) expect(db.getBook).toHaveBeenCalledWith(book.id);
		expect(db.getBookContent).not.toHaveBeenCalled();
		expect(db.loadBookWordIndex).not.toHaveBeenCalled();
	});
});

describe("the reader route's search", () => {
	const validate = (search: Record<string, unknown>) =>
		(Route.options.validateSearch as (s: Record<string, unknown>) => unknown)(search);

	it("takes `at` as a word index and drops anything else", () => {
		expect(validate({ at: 120 })).toEqual({ at: 120 });
		expect(validate({ at: "0" })).toEqual({ at: 0 });
		for (const at of [-1, 1.5, "12abc", "", null, "1e3", Number.MAX_VALUE, {}]) {
			expect(validate({ at })).toEqual({});
		}
		expect(validate({ at: 7, mode: "rsvp" })).toEqual({ at: 7, mode: "rsvp" });
	});
});
