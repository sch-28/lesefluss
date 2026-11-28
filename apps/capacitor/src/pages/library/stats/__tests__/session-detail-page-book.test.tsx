import { describe, expect, it, vi } from "vitest";
import type { ReadingSession } from "../../../../services/db/schema";
import { makeBook } from "../../../../test/book-fixture";
import { flush, render } from "../../../../test/render";

vi.mock("../../../../services/db/hooks", () => ({
	queryHooks: { useUpdateReadingSession: () => ({ mutate: vi.fn(), isPending: false }) },
}));

vi.mock("../../../../services/page-maps/use-pdf-pages", () => ({
	usePdfPages: (book: { fileFormat?: string } | null) =>
		book?.fileFormat === "pdf"
			? { pageCount: 40, pageOf: (word: number) => Math.floor(word / 5_000) }
			: null,
}));

const { SessionDetailSheet } = await import("../session-detail-sheet");

const sitting = {
	id: "s1",
	bookId: "b1",
	mode: "page",
	startedAt: new Date(2026, 10, 7, 18).getTime(),
	endedAt: new Date(2026, 10, 7, 18, 30).getTime(),
	durationMs: 1_800_000,
	wordsRead: 0,
	startWord: 11_400,
	endWord: 19_000,
	furthestWord: 19_000,
	wpmAvg: null,
	updatedAt: 0,
} as unknown as ReadingSession;

describe("a page book's session", () => {
	it.each([
		["page book", makeBook({ id: "b1", positionUnit: "page", wordCount: 200_000 }), false],
		["text book", makeBook({ id: "b1", wordCount: 200_000 }), true],
		[
			"text PDF read as Pages (LESE-300)",
			makeBook({ id: "b1", fileFormat: "pdf", wordCount: 200_000 }),
			false,
		],
	])("%s: words, speed and mode show only for words", async (name, book, showsWords) => {
		const view = await render(
			<SessionDetailSheet
				session={sitting}
				book={book}
				isSkimmed={false}
				onClose={() => {}}
				onDelete={() => {}}
			/>,
		);
		await flush();
		const text = document.body.textContent ?? "";
		for (const word of ["Words", "Speed", "Mode"]) expect(text.includes(word)).toBe(showsWords);
		const pages = name.startsWith("text PDF") ? "Page 3 → Page 4" : "Page 12 → Page 20";
		expect(text).toContain(showsWords ? "6% → 10%" : pages);
		view.unmount();
	});
});
