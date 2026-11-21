import { describe, expect, it } from "vitest";
import {
	forgetSameTextRevisions,
	recordSameTextRevision,
	revisionsWithSameText,
} from "../same-text-revisions";

describe("revisionsWithSameText", () => {
	it("follows identity steps forward from a revision, never back", () => {
		recordSameTextRevision("b", 1, 2);
		recordSameTextRevision("b", 2, 4);
		expect(revisionsWithSameText("b", 1)).toEqual([1, 2, 4]);
		expect(revisionsWithSameText("b", 2)).toEqual([2, 4]);
		expect(revisionsWithSameText("b", 4)).toEqual([4]);
		expect(revisionsWithSameText("other", 1)).toEqual([1]);
	});

	it("knows no step once a word-changing revision forgot the book", () => {
		recordSameTextRevision("c", 1, 2);
		forgetSameTextRevisions("c");
		expect(revisionsWithSameText("c", 1)).toEqual([1]);
	});

	it("ignores a step that does not move forward", () => {
		recordSameTextRevision("d", 2, 2);
		recordSameTextRevision("d", 3, 1);
		expect(revisionsWithSameText("d", 2)).toEqual([2]);
		expect(revisionsWithSameText("d", 3)).toEqual([3]);
	});
});
