import { describe, expect, it } from "vitest";
import {
	bookStatus,
	displayAuthor,
	isFinished,
	isLegacyFinishedPosition,
	isOnLastPage,
	nextRating,
	POSITIONS_PER_PAGE,
	progressPercent,
	RATING_MAX,
	RATING_STARS,
	ratingStars,
	readingProgress,
	sharedStatus,
	sittingMinutes,
	statusAfterRealSitting,
} from "../books";

const SAT = { firstSittingAt: 1000 };

describe("bookStatus", () => {
	it("derives from progress when no status is stored", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 0, ...SAT })).toBe("want");
		expect(bookStatus({ wordCount: 100, wordPosition: 50, ...SAT })).toBe("reading");
		expect(bookStatus({ wordCount: 100, wordPosition: 50, finishedAt: 7, ...SAT })).toBe(
			"finished",
		);
	});

	it("never derives Finished from the position, however near the end", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 96, ...SAT })).toBe("reading");
		expect(bookStatus({ wordCount: 100, wordPosition: 100, finishedAt: null, ...SAT })).toBe(
			"reading",
		);
		const lastPage = { wordCount: 3000, wordPosition: 2000, positionUnit: "page", ...SAT };
		expect(bookStatus(lastPage)).toBe("reading");
	});

	it("puts a book with a saved place past its start on Reading, with or without a real sitting (LESE-335)", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 3, firstSittingAt: null })).toBe("reading");
		expect(bookStatus({ wordCount: 100, wordPosition: 50, firstSittingAt: undefined })).toBe(
			"reading",
		);
		expect(
			bookStatus({ wordCount: 100, wordPosition: 3, status: "want", firstSittingAt: null }),
		).toBe("want");
	});

	it("shows others an automatic Reading only after a real sitting (LESE-335)", () => {
		expect(sharedStatus({ wordCount: 100, wordPosition: 3, firstSittingAt: null })).toBe("want");
		expect(sharedStatus({ wordCount: 100, wordPosition: 3, ...SAT })).toBe("reading");
		expect(
			sharedStatus({ wordCount: 100, wordPosition: 3, status: "reading", firstSittingAt: null }),
		).toBe("reading");
		expect(
			sharedStatus({ wordCount: 100, wordPosition: 3, finishedAt: 7, firstSittingAt: null }),
		).toBe("finished");
	});

	it("takes a reset book off Reading even though its first sitting stays recorded", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 0, ...SAT })).toBe("want");
	});

	it("counts a long book as reading before its progress rounds up to 1%", () => {
		expect(bookStatus({ wordCount: 1_200_000, wordPosition: 2_000, ...SAT })).toBe("reading");
	});

	it("keeps a book that once crossed the finished threshold finished through a reread", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 10, finishedAt: 5000, ...SAT })).toBe(
			"finished",
		);
		expect(bookStatus({ wordCount: 100, wordPosition: 10, finishedAt: null, ...SAT })).toBe(
			"reading",
		);
	});

	it("treats a book with no word count as unstarted", () => {
		expect(bookStatus({ wordCount: 0, wordPosition: 0, ...SAT })).toBe("want");
	});

	// The whole point of the column: a decision the reader made outranks whatever
	// the reading position implies, and keeps outranking it.
	it("keeps a stored status regardless of progress", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 100, status: "dropped", ...SAT })).toBe(
			"dropped",
		);
		expect(
			bookStatus({ wordCount: 100, wordPosition: 0, status: "finished", firstSittingAt: null }),
		).toBe("finished");
		expect(
			bookStatus({ wordCount: 100, wordPosition: 0, status: "reading", firstSittingAt: null }),
		).toBe("reading");
	});

	it("falls back to derivation for an unrecognised stored value", () => {
		expect(bookStatus({ wordCount: 100, wordPosition: 50, status: "abandoned", ...SAT })).toBe(
			"reading",
		);
		expect(bookStatus({ wordCount: 100, wordPosition: 50, status: null, ...SAT })).toBe("reading");
	});
});

describe("isFinished", () => {
	it("is the stored finish and nothing else", () => {
		expect(isFinished({ finishedAt: 1 })).toBe(true);
		expect(isFinished({ finishedAt: new Date(1) })).toBe(true);
		expect(isFinished({ finishedAt: null })).toBe(false);
		expect(isFinished({})).toBe(false);
	});
});

describe("isLegacyFinishedPosition", () => {
	it("keeps the old 95 % rule for words and the last page for page books", () => {
		expect(isLegacyFinishedPosition(285_000, 300_000)).toBe(true);
		expect(isLegacyFinishedPosition(284_999, 300_000)).toBe(false);
		expect(isLegacyFinishedPosition(285_000, 300_000, "page")).toBe(false);
		expect(isLegacyFinishedPosition(299_000, 300_000, "page")).toBe(true);
		expect(isLegacyFinishedPosition(0, 0)).toBe(false);
	});
});

describe("a page book's last page", () => {
	it.each([1, 2, 300])("is the last page of a %i-page book, and not a page before", (n) => {
		const count = n * POSITIONS_PER_PAGE;
		const last = (n - 1) * POSITIONS_PER_PAGE;
		expect(isOnLastPage(last, count)).toBe(true);
		expect(isOnLastPage(last - 1, count)).toBe(false);
		expect(progressPercent({ wordCount: count, wordPosition: last, positionUnit: "page" })).toBe(
			100,
		);
	});
});

describe("statusAfterRealSitting", () => {
	it("returns Want to read and Dropped to automatic, which the sitting's marker reads as Reading", () => {
		for (const status of ["want", "dropped"] as const) {
			expect(statusAfterRealSitting({ status })).toBeNull();
			expect(
				bookStatus({
					wordCount: 100,
					wordPosition: 10,
					status: statusAfterRealSitting({ status }),
					...SAT,
				}),
			).toBe("reading");
		}
	});

	it("sets Reading on a book once finished and set aside, where automatic would say Finished", () => {
		for (const status of ["want", "dropped"] as const) {
			const book = { wordCount: 100, wordPosition: 10, status, finishedAt: 1, ...SAT };
			expect(bookStatus({ ...book, status: statusAfterRealSitting(book) })).toBe("reading");
		}
	});

	it("leaves Finished, manual Reading and automatic alone", () => {
		expect(statusAfterRealSitting({ status: "finished", finishedAt: 1 })).toBeUndefined();
		expect(statusAfterRealSitting({ status: "reading" })).toBeUndefined();
		expect(statusAfterRealSitting({ status: null, finishedAt: 1 })).toBeUndefined();
	});
});

describe("nextRating", () => {
	it("sets a star full when it was not the current rating", () => {
		expect(nextRating(null, 4)).toBe(8);
		expect(nextRating(6, 4)).toBe(8);
	});

	it("drops to half when the tapped star is already full", () => {
		expect(nextRating(8, 4)).toBe(7);
	});

	it("returns to full on the next tap, so a half is never a dead end", () => {
		expect(nextRating(7, 4)).toBe(8);
	});

	it("handles a half on the first star", () => {
		expect(nextRating(null, 1)).toBe(2);
		expect(nextRating(2, 1)).toBe(1);
		expect(nextRating(1, 1)).toBe(2);
	});

	it("jumps to the tapped star rather than stepping", () => {
		expect(nextRating(9, 2)).toBe(4);
	});

	it("never leaves the 1..10 range", () => {
		for (let star = 1; star <= RATING_STARS; star++) {
			for (const current of [null, 1, 5, 9, 10]) {
				const next = nextRating(current, star);
				expect(next).toBeGreaterThanOrEqual(1);
				expect(next).toBeLessThanOrEqual(RATING_MAX);
			}
		}
	});
});

describe("ratingStars", () => {
	it("converts half-star units to stars", () => {
		expect(ratingStars(10)).toBe(5);
		expect(ratingStars(7)).toBe(3.5);
		expect(ratingStars(1)).toBe(0.5);
	});
});

describe("readingProgress", () => {
	it("clamps past the end of the book", () => {
		expect(readingProgress({ wordCount: 100, wordPosition: 120 })).toBe(100);
	});

	it("reports zero when the word count is unknown", () => {
		expect(readingProgress({ wordCount: 0, wordPosition: 42 })).toBe(0);
	});
});

describe("displayAuthor", () => {
	it("turns a catalogue's Last, First around", () => {
		expect(displayAuthor("Kristoff, Jay")).toBe("Jay Kristoff");
		expect(displayAuthor("Le Guin, Ursula K.")).toBe("Ursula K. Le Guin");
		expect(displayAuthor("van Gogh, Vincent")).toBe("Vincent van Gogh");
	});

	it("leaves First Last, suffixes and lists of full names as they are", () => {
		expect(displayAuthor("Jay Kristoff")).toBe("Jay Kristoff");
		expect(displayAuthor("Martin Luther King, Jr.")).toBe("Martin Luther King, Jr.");
		expect(displayAuthor("Jay Kristoff, Amie Kaufman")).toBe("Jay Kristoff, Amie Kaufman");
		expect(displayAuthor("Tolkien, J. R. R., Tolkien, Christopher")).toBe(
			"Tolkien, J. R. R., Tolkien, Christopher",
		);
	});

	it("turns each name of a list around", () => {
		expect(displayAuthor("Kaufman, Amie & Kristoff, Jay")).toBe("Amie Kaufman & Jay Kristoff");
		expect(displayAuthor("Pratchett, Terry; Gaiman, Neil")).toBe("Terry Pratchett; Neil Gaiman");
	});
});

describe("progressPercent", () => {
	const pages = (count: number, page: number, permille = 0) => ({
		positionUnit: "page",
		wordCount: count * POSITIONS_PER_PAGE,
		wordPosition: page * POSITIONS_PER_PAGE + permille,
	});

	it("reads a page book's last page as 100, even a short comic's", () => {
		expect(progressPercent(pages(10, 9))).toBe(100);
		expect(progressPercent(pages(3, 2, 400))).toBe(100);
	});

	it("decodes the page and the spot on it before the last page", () => {
		expect(progressPercent(pages(10, 0))).toBe(0);
		expect(progressPercent(pages(10, 4, 500))).toBe(45);
		expect(progressPercent(pages(10, 8, 999))).toBe(90);
	});

	it("leaves words at plain division", () => {
		expect(progressPercent({ wordCount: 1000, wordPosition: 960 })).toBe(96);
		expect(progressPercent({ wordCount: 1000, wordPosition: 960, positionUnit: "word" })).toBe(96);
	});
});

describe("sittingMinutes", () => {
	it("rounds a sitting to its nearest minute, a half minute up", () => {
		const cases: [number, number][] = [
			[0, 0],
			[29_999, 0],
			[30_000, 1],
			[89_999, 1],
			[90_000, 2],
			[100_000, 2],
			[-5_000, 0],
		];
		for (const [ms, minutes] of cases) expect(sittingMinutes(ms)).toBe(minutes);
	});
});
