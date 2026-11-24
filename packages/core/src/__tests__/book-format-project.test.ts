import { describe, expect, it } from "vitest";
import {
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	identityMap,
	projectBookMarkup,
	textOffset,
	WordIndex,
} from "../index";

const at = textOffset;

function markupOf(parts: Partial<BookMarkup>): BookMarkup {
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: [],
		marks: [],
		headings: [],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
		...parts,
	};
}

function textOf(text: string) {
	return { text, index: WordIndex.build(text, 1) };
}

describe("projectBookMarkup", () => {
	it("keeps every offset when the texts are the same", () => {
		const text = "One two three.\n\nFour five.";
		const markup = markupOf({
			blocks: [
				{ kind: "paragraph", start: at(0), end: at(14) },
				{ kind: "paragraph", start: at(16), end: at(26) },
			],
			marks: [{ type: "em", start: at(4), end: at(7) }],
			chapters: [{ title: "One", start: at(0) }],
		});
		const from = textOf(text);
		expect(projectBookMarkup(markup, from, from, identityMap(from.index.wordCount))).toEqual(
			markup,
		);
	});

	it("moves ranges onto the stored text's offsets around a word it lacks", () => {
		// The original has "really" the stored text dropped; "#" lines are the old importer's.
		const original = textOf("Chapter\n\nShe was really happy today.");
		const stored = textOf("# Chapter\n\nShe was happy today.");
		const runs = [
			{ from: 0, to: 0, length: 3 },
			{ from: 4, to: 3, length: 2 },
		];
		const projected = projectBookMarkup(
			markupOf({
				headings: [{ level: 1, start: at(0), end: at(7) }],
				blocks: [{ kind: "paragraph", start: at(9), end: at(36) }],
				marks: [
					{ type: "em", start: at(17), end: at(23) },
					{ type: "strong", start: at(13), end: at(29) },
					{ type: "em", start: at(25), end: at(27) },
				],
			}),
			original,
			stored,
			runs,
		);
		expect(projected?.headings).toEqual([{ level: 1, start: 2, end: 9 }]);
		expect(projected?.blocks).toEqual([{ kind: "paragraph", start: 11, end: 31 }]);
		// "really" alone is gone; "was really happy" keeps "was" and "happy"; "ap" of "happy" stays.
		expect(projected?.marks).toEqual([
			{ type: "strong", start: 15, end: 24 },
			{ type: "em", start: 20, end: 22 },
		]);
	});

	it("drops nested blocks with a parent left without words", () => {
		const original = textOf("Preface words. Body text.");
		const stored = textOf("Body text.");
		const projected = projectBookMarkup(
			markupOf({
				blocks: [
					{
						kind: "aside",
						start: at(0),
						end: at(14),
						children: [{ kind: "paragraph", start: at(0), end: at(14) }],
					},
					{ kind: "paragraph", start: at(15), end: at(25) },
				],
			}),
			original,
			stored,
			[{ from: 2, to: 0, length: 2 }],
		);
		expect(projected?.blocks).toEqual([{ kind: "paragraph", start: 0, end: 10 }]);
	});

	it("moves points forward, and past the last matched word to the end", () => {
		const original = textOf("Alpha beta gamma delta.");
		const stored = textOf("Alpha gamma.");
		const projected = projectBookMarkup(
			markupOf({
				imageAnchors: [
					{ at: at(6), image: "a" },
					{ at: at(17), image: "b" },
				],
				chapters: [{ title: "Beta", start: at(6) }],
			}),
			original,
			stored,
			[
				{ from: 0, to: 0, length: 1 },
				{ from: 2, to: 1, length: 1 },
			],
		);
		expect(projected?.imageAnchors).toEqual([
			{ at: 6, image: "a" },
			{ at: 12, image: "b" },
		]);
		expect(projected?.chapters).toEqual([{ title: "Beta", start: 6 }]);
	});

	it("never cuts a surrogate pair of the stored text", () => {
		const original = textOf("Go ab😀 now");
		const stored = textOf("Go a😀b now");
		const projected = projectBookMarkup(
			markupOf({ marks: [{ type: "em", start: at(3), end: at(5) }] }),
			original,
			stored,
			identityMap(3),
		);
		expect(projected?.marks).toEqual([{ type: "em", start: 3, end: 4 }]);
	});

	it("keeps empty table cells and scene breaks, each inside its parent (LESE-261)", () => {
		const original = textOf("Name Age\nBob 42\n\nThe end.");
		const stored = textOf("Intro\n\nName Age\nBob 42\n\nThe end.");
		const cell = (start: number, end: number) => ({
			kind: "tableCell" as const,
			start: at(start),
			end: at(end),
		});
		const projected = projectBookMarkup(
			markupOf({
				blocks: [
					{
						kind: "table",
						start: at(0),
						end: at(15),
						children: [
							{
								kind: "tableRow",
								start: at(0),
								end: at(8),
								children: [cell(0, 4), cell(5, 8), cell(8, 8)],
							},
							{
								kind: "tableRow",
								start: at(9),
								end: at(15),
								children: [cell(9, 9), cell(9, 12), cell(13, 15)],
							},
						],
					},
					{ kind: "sceneBreak", start: at(16), end: at(16) },
					{ kind: "paragraph", start: at(17), end: at(25) },
				],
			}),
			original,
			stored,
			[{ from: 0, to: 1, length: 6 }],
		);
		expect(projected?.blocks).toEqual([
			{
				kind: "table",
				start: 7,
				end: 22,
				children: [
					{
						kind: "tableRow",
						start: 7,
						end: 15,
						children: [cell(7, 11), cell(12, 15), cell(15, 15)],
					},
					{
						kind: "tableRow",
						start: 16,
						end: 22,
						children: [cell(16, 16), cell(16, 19), cell(20, 22)],
					},
				],
			},
			{ kind: "sceneBreak", start: 24, end: 24 },
			{ kind: "paragraph", start: 24, end: 32 },
		]);
	});

	it("keeps an empty block after the last word at the end of the text (LESE-261)", () => {
		const original = textOf("Gone words. The end.");
		const stored = textOf("The end.");
		const projected = projectBookMarkup(
			markupOf({
				blocks: [
					{ kind: "paragraph", start: at(12), end: at(20) },
					{
						kind: "table",
						start: at(20),
						end: at(20),
						children: [{ kind: "tableCell", start: at(20), end: at(20) }],
					},
					{ kind: "sceneBreak", start: at(20), end: at(20) },
				],
			}),
			original,
			stored,
			[{ from: 2, to: 0, length: 2 }],
		);
		expect(projected?.blocks).toEqual([
			{ kind: "paragraph", start: 0, end: 8 },
			{ kind: "table", start: 8, end: 8, children: [{ kind: "tableCell", start: 8, end: 8 }] },
			{ kind: "sceneBreak", start: 8, end: 8 },
		]);
	});
});
