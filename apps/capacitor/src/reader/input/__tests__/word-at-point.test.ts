import { afterEach, describe, expect, it, vi } from "vitest";
import { bisectCaret, type Caret, caretAt, wordAtPoint } from "../word-at-point";
import { CHAR_PX, mountedLine, nearestBoundary, TEXT } from "./input-fixture";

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

	it("finds no word outside the book text", () => {
		const { section } = mountedLine();
		expect(wordAtPoint([section], 25, 500, bisectCaret)).toBeNull();
	});
});
