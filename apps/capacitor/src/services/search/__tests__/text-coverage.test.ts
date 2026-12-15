import { describe, expect, it } from "vitest";
import { searchableLine, searchableState } from "../text-coverage";

const counts = (books: [number, number], chapters: [number, number] = [0, 0]) => ({
	books: { searchable: books[0], total: books[1] },
	chapters: { searchable: chapters[0], total: chapters[1] },
});

describe("searchable coverage", () => {
	it("says plainly whether search finds words inside books yet", () => {
		expect(searchableState(counts([3, 3]), false)).toBe("Search finds words inside all of them");
		expect(searchableState(counts([1, 3]), true)).toBe(
			"Search finds words inside these so far; the rest are indexed in the background",
		);
		expect(searchableState(counts([0, 3]), false)).toBe("Not searchable yet");
	});

	it("promises nothing for an empty library", () => {
		expect(searchableState(counts([0, 0]), false)).toBe("No books to search yet");
	});

	it("counts series chapters apart only when there are any", () => {
		expect(searchableLine(counts([1, 2]))).toBe("1 of 2 books");
		expect(searchableLine(counts([1, 2], [3, 4]))).toBe("1 of 2 books, 3 of 4 series chapters");
	});
});
