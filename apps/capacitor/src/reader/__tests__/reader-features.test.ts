import { textOffset } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { Bookmark } from "@/services/db/schema";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";
import {
	blockStartWords,
	bookmarkRows,
	chaptersOf,
	lastIndexAtOrBefore,
} from "../shell/book-outline";
import { type BackState, backStep } from "../shell/reader-back";
import { searchHits, stepHit } from "../shell/search-hits";

/** Three paragraphs of ten words `p<i>w<j>`, each paragraph a chapter after the first. */
function book() {
	const parts = Array.from({ length: 3 }, (_, i) =>
		Array.from({ length: 10 }, (_, w) => `p${i}w${w}`).join(" "),
	);
	const text = parts.join("\n\n");
	const blocks = [];
	let at = 0;
	for (const p of parts) {
		blocks.push(block("paragraph", { start: at, end: at + p.length }));
		at += p.length + 2;
	}
	const chapters = [
		{ title: "One", start: textOffset(blocks[1].start) },
		{ title: "Two", start: textOffset(blocks[2].start), level: 2 },
	];
	return modelOf(text, markupOf({ blocks, chapters }));
}

describe("search hits", () => {
	it("marks each match's words, a match across words spanning them all", () => {
		const model = book();
		const across = searchHits(model.text, model.wordChars, "p1w8 p1w9", -1);
		expect(across?.spans).toEqual([{ start: 18, end: 20 }]);
		const part = searchHits(model.text, model.wordChars, "w3", -1);
		expect(part?.spans.map((s) => s.start)).toEqual([3, 13, 23]);
		expect(part?.spans.every((s) => s.end === s.start + 1)).toBe(true);
	});

	it("starts at the match the search list opened, and steps round both ends", () => {
		const model = book();
		const at = model.text.indexOf("p1w3") + 2;
		const hits = searchHits(model.text, model.wordChars, "w3", at);
		expect(hits?.index).toBe(1);
		if (!hits) return;
		expect(stepHit(stepHit(hits, 1), 1).index).toBe(0);
		expect(stepHit({ ...hits, index: 0 }, -1).index).toBe(2);
		expect(hits.isCapped).toBe(false);
	});

	it("has no hits without a match", () => {
		const model = book();
		expect(searchHits(model.text, model.wordChars, "zz", -1)).toBeNull();
	});
});

describe("book outline", () => {
	it("puts each chapter at the word its text starts with", () => {
		expect(chaptersOf(book())).toEqual([
			{ title: "One", startWord: 10 },
			{ title: "Two", startWord: 20, level: 2 },
		]);
	});

	it("lands a scrub on the block holding the word", () => {
		const starts = blockStartWords(book());
		expect(starts).toEqual([0, 10, 20]);
		expect(starts[lastIndexAtOrBefore(starts, 17)]).toBe(10);
		expect(starts[lastIndexAtOrBefore(starts, 20)]).toBe(20);
		expect(lastIndexAtOrBefore(starts, -1)).toBe(0);
	});

	it("shows a bookmark with its chapter, percent and first line", () => {
		const model = book();
		const bookmark = { id: "b1", word: 25, label: null, createdAt: 1 } as unknown as Bookmark;
		const [row] = bookmarkRows([bookmark], chaptersOf(model), model);
		expect(row).toMatchObject({ id: "b1", word: 25, chapterTitle: "Two", percent: 83 });
		expect(row.firstLine).toBe("p2w5 p2w6 p2w7 p2w8 p2w9");
	});
});

describe("Android back on the new reader", () => {
	const none: BackState = {
		isSelecting: false,
		hasSearchHits: false,
		isRsvp: false,
		isVoiceOn: false,
		isBrowsing: false,
	};

	it("leaves the selection, the search, RSVP, read aloud and browsing, in that order, before the book", () => {
		const all = {
			...none,
			isSelecting: true,
			hasSearchHits: true,
			isRsvp: true,
			isVoiceOn: true,
			isBrowsing: true,
		};
		const order: (string | null)[] = [];
		const state: BackState = { ...all };
		const keys = ["isSelecting", "hasSearchHits", "isRsvp", "isVoiceOn", "isBrowsing"] as const;
		for (const key of keys) {
			order.push(backStep(state));
			state[key] = false;
		}
		order.push(backStep(state));
		expect(order).toEqual(["selection", "search", "rsvp", "voice", "browse", null]);
	});
});
