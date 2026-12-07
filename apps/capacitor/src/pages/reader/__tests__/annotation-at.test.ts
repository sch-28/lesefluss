import { describe, expect, it } from "vitest";
import type { GlossaryEntry, Highlight } from "../../../services/db/schema";
import { glossaryEntryAt, highlightAt } from "../annotation-at";
import type { GlossaryRange } from "../use-glossary-decorations";

const highlight = (id: string, startWord: number, endWord: number) =>
	({ id, startWord, endWord }) as Highlight;
const entry = (id: string) => ({ id, label: id }) as GlossaryEntry;
const range = (entryId: string, startWord: number, endWord: number) =>
	({ entryId, startWord, endWord }) as GlossaryRange;

describe("annotation at a word", () => {
	it("finds the highlight whose inclusive range holds the word", () => {
		const rows = [highlight("a", 2, 4), highlight("b", 9, 9)];
		expect(highlightAt(rows, 4)?.id).toBe("a");
		expect(highlightAt(rows, 9)?.id).toBe("b");
		expect(highlightAt(rows, 5)).toBeUndefined();
	});

	it("finds the glossary entry of the marked range under the word", () => {
		const ranges = new Map([
			[0, [range("kel", 3, 4)]],
			[1, [range("ash", 20, 20)]],
		]);
		const entries = [entry("kel"), entry("ash")];
		expect(glossaryEntryAt(ranges, entries, 4)?.id).toBe("kel");
		expect(glossaryEntryAt(ranges, entries, 20)?.id).toBe("ash");
		expect(glossaryEntryAt(ranges, entries, 5)).toBeUndefined();
	});
});
