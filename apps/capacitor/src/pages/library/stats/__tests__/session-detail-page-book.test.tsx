import { describe, expect, it, vi } from "vitest";
import type { ReadingSession } from "../../../../services/db/schema";
import { makeBook } from "../../../../test/book-fixture";
import { flush, render } from "../../../../test/render";

vi.mock("../../../../services/db/hooks", () => ({
	queryHooks: { useUpdateReadingSession: () => ({ mutate: vi.fn(), isPending: false }) },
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
	])("%s: words, speed and mode show only for words", async (_, book, showsWords) => {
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
		expect(text).toContain(showsWords ? "6% → 10%" : "Page 12 → Page 20");
		view.unmount();
	});
});
