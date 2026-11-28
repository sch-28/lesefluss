import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../../test/book-fixture";
import { type Rendered, render } from "../../../../test/render";

const textPdf = makeBook({
	id: "text30",
	title: "text30",
	fileFormat: "pdf",
	wordCount: 3_000,
	wordPosition: 400 as never,
	status: "reading",
});
const epub = makeBook({ id: "ms", title: "Morning Star", wordCount: 1_000, status: "reading" });
const shelf = [
	{
		id: "text30",
		title: "text30",
		author: null,
		coverImage: null,
		detail: "13% read",
		percent: 13,
		href: "/b/text30",
	},
	{
		id: "ms",
		title: "Morning Star",
		author: null,
		coverImage: null,
		detail: "40% read",
		percent: 40,
		href: "/b/ms",
	},
];

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate: vi.fn() }) }));
vi.mock("../../book-actions/use-book-actions", () => ({
	useBookActions: () => ({ open: vi.fn(), overlays: null }),
}));
vi.mock("../../../../services/db/hooks", () => ({
	queryHooks: {
		useStatsCurrentlyReading: () => ({ data: shelf, isPending: false }),
		useBooks: () => ({ data: { books: [textPdf, epub] } }),
	},
}));
vi.mock("../../../../services/page-maps/use-pdf-pages", () => ({
	usePdfPages: (book: { id: string } | null) =>
		book?.id === "text30" ? { pageCount: 30, pageOf: () => 4 } : null,
}));

const { CurrentlyReading } = await import("../currently-reading");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("Currently reading (LESE-310)", () => {
	it("names the page of a book read as Pages, as its card does, and the percent of the others", async () => {
		view = await render(<CurrentlyReading />);
		const text = view.text();
		expect(text).toContain("Page 5 of 30");
		expect(text).not.toContain("13% read");
		expect(text).toContain("40% read");
	});
});
