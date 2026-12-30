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
import { currentMarks } from "../shell/hit-jump";
import { stepHit } from "../shell/hit-steps";
import { type BackState, backStep } from "../shell/reader-back";
import { searchHits } from "../shell/search-hits";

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
	it("marks the current hit's own words apart (LESE-416.1)", () => {
		const model = book();
		const apart = searchHits(model.text, model.wordChars, "p1w2 p1w7", -1);
		const hits = searchHits(model.text, model.wordChars, "p1", model.text.indexOf("p1w3"));
		if (!apart || !hits) throw new Error("no hits");
		expect(currentMarks(apart)).toEqual(apart.marks);
		expect(currentMarks(hits)).toEqual([{ start: 13, end: 14 }]);
		expect(currentMarks(stepHit(hits, 1))).toEqual([{ start: 14, end: 15 }]);
	});

	it("marks each hit's words, a hit of several words spanning them all", () => {
		const model = book();
		const across = searchHits(model.text, model.wordChars, "p1w9 P1W8", -1);
		expect(across?.spans).toEqual([{ start: 18, end: 20 }]);
		expect(across?.marks).toEqual([
			{ start: 18, end: 19 },
			{ start: 19, end: 20 },
		]);
		const apart = searchHits(model.text, model.wordChars, "p1w2 p1w7", -1);
		expect(apart?.spans).toEqual([{ start: 12, end: 18 }]);
		expect(apart?.marks).toEqual([
			{ start: 12, end: 13 },
			{ start: 17, end: 18 },
		]);
		const prefix = searchHits(model.text, model.wordChars, "p1", -1);
		expect(prefix?.spans.map((s) => s.start)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
		expect(searchHits(model.text, model.wordChars, "w3", -1)).toBeNull();
	});

	it("starts at the hit the search list opened, and steps round both ends", () => {
		const model = book();
		const hits = searchHits(model.text, model.wordChars, "p1", model.text.indexOf("p1w3"));
		expect(hits?.index).toBe(3);
		if (!hits) return;
		expect(stepHit({ ...hits, index: 9 }, 1).index).toBe(0);
		expect(stepHit({ ...hits, index: 0 }, -1).index).toBe(9);
		expect(hits.all).toBeUndefined();
	});

	it("counts on past its limit only once a step or the place needs it (LESE-432.10)", () => {
		const model = book();
		const capped = searchHits(model.text, model.wordChars, "p1", -1, 4);
		expect(capped?.spans).toHaveLength(4);
		if (!capped) return;
		const next = stepHit({ ...capped, index: 3 }, 1);
		expect(next.index).toBe(4);
		expect(next.spans).toHaveLength(10);
		const far = model.text.indexOf("p1w7");
		expect(searchHits(model.text, model.wordChars, "p1", far, 4)).toMatchObject({ index: 7 });
	});

	it("starts a jump from inside or past the hits at the next hit, else the last", () => {
		const model = book();
		const inside = model.text.indexOf("p1w3") + 2;
		expect(searchHits(model.text, model.wordChars, "p1", inside)?.index).toBe(3);
		expect(searchHits(model.text, model.wordChars, "p1", model.text.indexOf("p2w0"))?.index).toBe(
			9,
		);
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

describe("Android back", () => {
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
