import { describe, expect, it } from "vitest";
import { hitBoxesOf } from "../page-search-hits";
import type { PageWord } from "../page-words";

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
