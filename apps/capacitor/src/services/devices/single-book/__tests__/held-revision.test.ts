// @vitest-environment node
import { WordIndex, wordPos } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { heldByteToCurrentWord } from "../held-revision";

const REV1 = "One two three four.";
const index = WordIndex.build(REV1);
const byteOfThree = index.byteOf(wordPos(2));
const sent = {
	bookId: "aaaaaaaa",
	contentRev: 1,
	wordIndex: index.serialize(),
	maps: [[{ from: 0, to: 1, length: 4 }]],
};

describe("heldByteToCurrentWord", () => {
	it("maps a held byte offset onto the current revision's word", () => {
		expect(heldByteToCurrentWord(sent, 2, byteOfThree)).toBe(3);
	});

	it("refuses when the maps do not reach the current revision", () => {
		expect(heldByteToCurrentWord(sent, 3, byteOfThree)).toBeNull();
	});

	it("refuses without the held revision's index", () => {
		expect(heldByteToCurrentWord({ ...sent, wordIndex: null }, 2, byteOfThree)).toBeNull();
	});
});
