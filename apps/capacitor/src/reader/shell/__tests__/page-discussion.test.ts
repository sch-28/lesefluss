import type { DiscussionComment } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { aheadLine, pinsOf, reachedWordOf, throughPageOf } from "../page-discussion";

const pia = { userId: "u1", handle: "pia", name: "Pia", avatarUrl: null };
const rosa = { userId: "u2", handle: "rosa", name: "", avatarUrl: null };
const comment = (over: Partial<DiscussionComment>): DiscussionComment => ({
	id: "c1",
	kind: "comment",
	anchorKind: "page",
	isOwn: false,
	startWord: 5000,
	endWord: 5000,
	startCharInWord: 0,
	endCharInWord: 0,
	createdAt: 0,
	reactions: [],
	author: pia,
	body: "Look",
	editedAt: null,
	removed: false,
	replies: [],
	...over,
});

describe("page discussion", () => {
	it("pins only the comments with a spot, counting their replies", () => {
		const pins = pinsOf([
			comment({ pin: { page: 5, x: 0.1, y: 0.2 } }),
			comment({ id: "c2", anchorKind: "range" }),
		]);
		expect(pins).toEqual([
			{ id: "c1", page: 5, x: 0.1, y: 0.2, count: 1, label: "Comment by Pia" },
		]);
	});

	it("names who is ahead and on which page", () => {
		expect(
			aheadLine([
				{ author: pia, furthestWord: 17_400 },
				{ author: rosa, furthestWord: 11_000 },
			]),
		).toBe("Pia is on page 18, @rosa on page 12.");
		expect(aheadLine(undefined)).toBeNull();
		expect(aheadLine([])).toBeNull();
	});
});

describe("the pages a reader has reached", () => {
	it("counts a double page's second page as shown, in either order", () => {
		expect(throughPageOf([4, 5])).toBe(5);
		expect(throughPageOf([5, 4])).toBe(5);
		expect(throughPageOf([3])).toBe(3);
		expect(throughPageOf([])).toBeUndefined();
	});

	it("raises a saved position to the start of the last page on screen, never lowers it", () => {
		expect(reachedWordOf(4_000, 5)).toBe(5_000);
		expect(reachedWordOf(5_400, 5)).toBe(5_400);
		expect(reachedWordOf(4_000, undefined)).toBe(4_000);
	});
});
