import { describe, expect, it } from "vitest";
import type { BulkOutcome } from "../../../services/db/hooks/use-bulk-books";
import {
	bookCount,
	bulkSummary,
	deleteLines,
	deleteTitle,
	seriesDeleteLine,
} from "../bulk-summary";

function outcome(over: Partial<BulkOutcome> = {}): BulkOutcome {
	return { kind: "delete", succeeded: 0, failures: [], ...over };
}

const failure = (title: string) => ({ title, reason: "Couldn't delete this book" });

describe("bookCount", () => {
	it("uses the singular for one", () => {
		expect(bookCount(1)).toBe("1 book");
		expect(bookCount(0)).toBe("0 books");
		expect(bookCount(12)).toBe("12 books");
	});
});

describe("deleteTitle", () => {
	it("counts books and series apart", () => {
		expect(deleteTitle(1, 0)).toBe("Delete book?");
		expect(deleteTitle(3, 0)).toBe("Delete 3 books?");
		expect(deleteTitle(0, 1)).toBe("Delete series?");
		expect(deleteTitle(0, 2)).toBe("Delete 2 series?");
		expect(deleteTitle(2, 1)).toBe("Delete 2 books and 1 series?");
	});
});

describe("deleteLines", () => {
	it("names each series with its chapter count, before the books", () => {
		expect(
			deleteLines(
				["Dune", "Emma"],
				[
					{ title: "Gifted", chapterCount: 143 },
					{ title: "Short", chapterCount: 1 },
				],
			),
		).toEqual(["Gifted (series, 143 chapters)", "Short (series, 1 chapter)", "Dune", "Emma"]);
	});

	it("still says the chapters go when their count has not loaded", () => {
		expect(seriesDeleteLine({ title: "Gifted", chapterCount: undefined })).toBe(
			"Gifted (series and all its chapters)",
		);
	});
});

describe("bulkSummary", () => {
	it("reports a clean run with no detail to explain", () => {
		const summary = bulkSummary(outcome({ succeeded: 3 }));
		expect(summary).toEqual({ headline: "Deleted 3 books", hasFailures: false });
	});

	it("uses the singular for one book", () => {
		expect(bulkSummary(outcome({ succeeded: 1 })).headline).toBe("Deleted 1 book");
	});

	it("names the action", () => {
		expect(bulkSummary(outcome({ kind: "status", succeeded: 2 })).headline).toBe("Updated 2 books");
	});

	it("reports a partial run as a count out of the total attempted", () => {
		const summary = bulkSummary(outcome({ succeeded: 9, failures: [failure("A"), failure("B")] }));
		expect(summary.headline).toBe("Deleted 9 of 11");
		expect(summary.hasFailures).toBe(true);
		expect(summary.detail).toContain('"A"');
		expect(summary.detail).toContain('"B"');
	});

	it("lists why each book failed, not just that it did", () => {
		const summary = bulkSummary(
			outcome({
				succeeded: 1,
				failures: [{ title: "Dune", reason: "Too many tags on this book" }],
			}),
		);
		expect(summary.detail).toBe('"Dune" — Too many tags on this book');
	});

	it("collapses a long failure list", () => {
		const failures = ["A", "B", "C", "D", "E", "F", "G"].map(failure);
		const summary = bulkSummary(outcome({ succeeded: 0, failures }));
		expect(summary.detail).toContain('"E"');
		expect(summary.detail).not.toContain('"F"');
		expect(summary.detail).toContain("and 2 more");
	});

	// A reader who confirmed "Delete 2 books?" must not be told the update failed.
	it("uses the failed action's own verb", () => {
		const failures = [failure("A"), failure("B")];
		expect(bulkSummary(outcome({ kind: "delete", succeeded: 0, failures })).headline).toBe(
			"Couldn't delete 2 books",
		);
		expect(bulkSummary(outcome({ kind: "status", succeeded: 0, failures })).headline).toBe(
			"Couldn't update 2 books",
		);
	});

	it("does not claim any success when everything failed", () => {
		const summary = bulkSummary(outcome({ succeeded: 0, failures: [failure("A"), failure("B")] }));
		expect(summary.headline).not.toMatch(/Deleted \d/);
	});

	it("handles a single total failure", () => {
		expect(bulkSummary(outcome({ succeeded: 0, failures: [failure("A")] })).headline).toBe(
			"Couldn't delete this book",
		);
	});
});

describe("bulkSummary with series (LESE-406)", () => {
	it("names series that were deleted, alone or beside books", () => {
		expect(
			bulkSummary(outcome({ succeeded: 1, series: { succeeded: 1, failed: 0 } })).headline,
		).toBe("Deleted 1 series");
		expect(
			bulkSummary(outcome({ succeeded: 3, series: { succeeded: 1, failed: 0 } })).headline,
		).toBe("Deleted 2 books and 1 series");
	});

	it("names the series that could not be deleted", () => {
		const one = [{ title: "Worm", reason: "Couldn't delete this series" }];
		expect(
			bulkSummary(outcome({ failures: one, series: { succeeded: 0, failed: 1 } })).headline,
		).toBe("Couldn't delete this series");
		expect(
			bulkSummary(outcome({ failures: [...one, ...one], series: { succeeded: 0, failed: 2 } }))
				.headline,
		).toBe("Couldn't delete 2 series");
	});
});
