import { afterEach, describe, expect, it, vi } from "vitest";
import { bisectCaret, type Caret, caretAt, wordAtPoint } from "../word-at-point";
import { CHAR_PX, LINE_PX, mountedLine, nearestBoundary, TEXT } from "./input-fixture";

type CaretDoc = {
	caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number };
	caretRangeFromPoint?: (x: number, y: number) => Range;
};
const doc = document as unknown as CaretDoc;

afterEach(() => {
	delete doc.caretPositionFromPoint;
	delete doc.caretRangeFromPoint;
	vi.restoreAllMocks();
});

/** Both halves of every letter, where a caret API answers a different boundary than a box test. */
const letterPoints = () =>
	[...TEXT].flatMap((c, i) => (c === " " ? [] : [i * CHAR_PX + 2, i * CHAR_PX + 8]));

const expectedWord = (x: number) => TEXT.slice(0, Math.floor(x / CHAR_PX)).split(" ").length - 1;

describe("word at point", () => {
	it("finds the same word with caretPositionFromPoint, caretRangeFromPoint and the bisect fallback", () => {
		const { section, node } = mountedLine();
		const byStrategy = (caret: (d: Document, x: number, y: number) => Caret | null) =>
			letterPoints().map((x) => wordAtPoint([section], x, 10, caret));

		const bisected = byStrategy(bisectCaret);
		doc.caretRangeFromPoint = (x) => {
			const range = document.createRange();
			range.setStart(node, nearestBoundary(node, x));
			return range;
		};
		const ranged = byStrategy(caretAt);
		doc.caretPositionFromPoint = (x) => ({ offsetNode: node, offset: nearestBoundary(node, x) });
		const positioned = byStrategy(caretAt);

		const expected = letterPoints().map(expectedWord);
		expect(bisected).toEqual(expected);
		expect(ranged).toEqual(expected);
		expect(positioned).toEqual(expected);
	});

	it("uses the fallback only when the WebView lacks both caret APIs", () => {
		const { node } = mountedLine();
		expect(caretAt(document, 25, 10)).toEqual({ node, offset: 2 });
		doc.caretRangeFromPoint = () => {
			const range = document.createRange();
			range.setStart(node, 7);
			return range;
		};
		expect(caretAt(document, 25, 10)).toEqual({ node, offset: 7 });
	});

	it("I5c: finds no word beside the column, where the caret APIs snap to the line's last letter", () => {
		const { section, node } = mountedLine();
		doc.caretPositionFromPoint = (x) => ({ offsetNode: node, offset: nearestBoundary(node, x) });
		const end = TEXT.length * CHAR_PX;
		expect(wordAtPoint([section], end + 4, 10), "a press just past the last letter").toBe(3);
		expect(wordAtPoint([section], end + 60, 10), "a click in the margin").toBeNull();
		expect(wordAtPoint([section], 25, 10 + 60), "below the line").toBeNull();
	});

	it("I5c: a press in a wide line gap still finds the word on its line", () => {
		const { section, node } = mountedLine();
		doc.caretPositionFromPoint = (x) => ({ offsetNode: node, offset: nearestBoundary(node, x) });
		const line = node.parentElement as HTMLElement;
		line.style.lineHeight = `${LINE_PX + 40}px`;
		expect(wordAtPoint([section], 25, LINE_PX + 18), "within half the gap below").toBe(
			expectedWord(25),
		);
		expect(wordAtPoint([section], 25, LINE_PX + 24), "past half the gap").toBeNull();
	});

	it("finds no word outside the book text", () => {
		const { section } = mountedLine();
		expect(wordAtPoint([section], 25, 500, bisectCaret)).toBeNull();
	});
});
