import { describe, expect, it } from "vitest";
import { hitBoxesOf } from "../page-search-hits";
import { type PageWord, pageWordsOf } from "../page-words";

/** One line of words, each 10 wide with a 2 gap, linked to book words from `first` on. */
function line(texts: string[], first: number): PageWord[] {
	return texts.map((text, i) => ({
		text,
		rects: [{ x: i * 12, y: 0, width: 10, height: 10 }],
		nth: { start: i, end: i + 1 },
		book: first + i,
	}));
}

describe("hitBoxesOf", () => {
	const words = line(["the", "quick", "brown", "fox", "jumps"], 100);

	it("boxes only a hit's matched words, not the words between them", () => {
		const boxes = hitBoxesOf(words, {
			spans: [{ start: 101, end: 104 }],
			marks: [
				{ start: 101, end: 102 },
				{ start: 103, end: 104 },
			],
		});
		expect(boxes.map((box) => [box.rect.x, box.rect.width, box.key])).toEqual([
			[12, 10, "0"],
			[36, 10, "0"],
		]);
	});

	it("joins adjacent matched words of one hit into one box", () => {
		const boxes = hitBoxesOf(words, {
			spans: [{ start: 101, end: 103 }],
			marks: [{ start: 101, end: 103 }],
		});
		expect(boxes.map((box) => [box.rect.x, box.rect.width])).toEqual([[12, 22]]);
	});

	it("keys each box by its own hit", () => {
		const boxes = hitBoxesOf(words, {
			spans: [
				{ start: 100, end: 101 },
				{ start: 104, end: 105 },
			],
			marks: [
				{ start: 100, end: 101 },
				{ start: 104, end: 105 },
			],
		});
		expect(boxes.map((box) => box.key)).toEqual(["0", "1"]);
	});

	it("boxes a hit in its own column, not the next column's run on its line (LESE-414.2 ac-2)", () => {
		const runs = [
			{ text: "Elbphilharmonie Hamburg", rect: { x: 0.1, y: 0.1, width: 0.38, height: 0.02 } },
			{
				text: "Der auf",
				rect: { x: 0.55, y: 0.1, width: 0.12, height: 0.02 },
				spaced: true as const,
			},
		];
		const book = { start: 0, words: ["Elbphilharmonie", "Hamburg", "Der", "auf"] };
		const page = pageWordsOf([{ top: 0.1, bottom: 0.12, text: "", runs }], 2, book);
		const [box, ...rest] = hitBoxesOf(page, {
			spans: [{ start: 1, end: 2 }],
			marks: [{ start: 1, end: 2 }],
		});
		expect(rest).toEqual([]);
		expect(box.rect.x + box.rect.width).toBeLessThanOrEqual(0.48 + 1e-9);
	});

	it("marks a word split into two abutting runs as one hit (LESE-414.2 ac-3)", () => {
		const runs = [
			{ text: "Tick", rect: { x: 0.1, y: 0.1, width: 0.04, height: 0.02 } },
			{ text: "et", rect: { x: 0.14, y: 0.1, width: 0.02, height: 0.02 } },
		];
		const page = pageWordsOf([{ top: 0.1, bottom: 0.12, text: "", runs }], 2, {
			start: 7,
			words: ["Ticket"],
		});
		const boxes = hitBoxesOf(page, {
			spans: [{ start: 7, end: 8 }],
			marks: [{ start: 7, end: 8 }],
		});
		expect(boxes.map((b) => [b.rect.x, b.rect.width])).toEqual([[0.1, expect.closeTo(0.06)]]);
	});

	it("still marks a hit on a PDF imported before, whose book text glues the two runs (LESE-414.2)", () => {
		const runs = [
			{ text: "Elbphilharmonie Hamburg", rect: { x: 0.1, y: 0.1, width: 0.38, height: 0.02 } },
			{
				text: "Der auf",
				rect: { x: 0.55, y: 0.1, width: 0.12, height: 0.02 },
				spaced: true as const,
			},
		];
		const book = { start: 0, words: ["Elbphilharmonie", "HamburgDer", "auf"] };
		const page = pageWordsOf([{ top: 0.1, bottom: 0.12, text: "", runs }], 2, book);
		expect(page.map((word) => word.book)).toEqual([0, 1, 1, 2]);
		const boxes = hitBoxesOf(page, {
			spans: [{ start: 1, end: 2 }],
			marks: [{ start: 1, end: 2 }],
		});
		expect(boxes.length).toBeGreaterThan(0);
	});

	it("boxes nothing on words not linked to the book", () => {
		const unlinked = words.map((word) => ({ ...word, book: null }));
		expect(
			hitBoxesOf(unlinked, {
				spans: [{ start: 100, end: 105 }],
				marks: [{ start: 100, end: 105 }],
			}),
		).toEqual([]);
	});
});
