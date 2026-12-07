import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { multiBookWordExchange } from "../word-exchange";

const REV1 = "a b c d e f g h i j";
const held = WordIndex.build(REV1).serialize();
// Rev 2 puts two words in front.
const MAPS = [[{ from: 0, to: 2, length: 10 }]];
const book = { contentRev: 2, wordCount: 12 };

describe("multiBookWordExchange", () => {
	it("scales a copy of the current text by the two word counts", () => {
		const exchange = multiBookWordExchange(null, { contentRev: 1, wordCount: 10 }, 20);
		expect([exchange?.toApp(10), exchange?.toDevice(5)]).toEqual([5, 10]);
	});

	it("goes through the kept maps for an older copy, scaling only within it", () => {
		const sent = { bookId: "b", contentRev: 1, wordIndex: held, maps: MAPS };
		const exchange = multiBookWordExchange(sent, book, 20);
		expect([exchange?.toApp(10), exchange?.toDevice(7)]).toEqual([7, 10]);
	});

	it("goes through the map of another text of the book's first revision, the row stepped back to 0", () => {
		const sent = { bookId: "b", contentRev: 0, wordIndex: held, maps: MAPS };
		const exchange = multiBookWordExchange(sent, { contentRev: 1, wordCount: 12 }, 20);
		expect([exchange?.toApp(10), exchange?.toDevice(7)]).toEqual([7, 10]);
	});

	it("exchanges nothing it cannot place", () => {
		const sent = { bookId: "b", contentRev: 1, wordIndex: held, maps: MAPS };
		expect(multiBookWordExchange(null, book, 20)).toBeNull();
		expect(multiBookWordExchange({ ...sent, wordIndex: null }, book, 20)).toBeNull();
		expect(multiBookWordExchange({ ...sent, maps: [] }, book, 20)).toBeNull();
		expect(multiBookWordExchange({ ...sent, contentRev: 3 }, book, 20)).toBeNull();
	});
});
