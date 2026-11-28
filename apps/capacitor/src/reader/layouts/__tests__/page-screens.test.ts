// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Chunk } from "../page-chunks";
import { pagesInSpan } from "../page-screens";

const chunk = { el: null, startWord: 1000, endWord: 2000 } as unknown as Chunk;
/** Ten screens of 100 words each. */
const pageOfWord = (word: number) => Math.floor((word - 1000) / 100);

describe("the screens of a span of words", () => {
	it("are exact for a span inside the chunk on show", () => {
		const at = { page: 5, pages: 10 };
		expect(pagesInSpan({ start: 1200, end: 1600 }, chunk, at, pageOfWord)).toEqual({
			page: 4,
			pages: 4,
		});
	});

	it("are estimated at the chunk's words per screen beyond it", () => {
		const at = { page: 0, pages: 10 };
		expect(pagesInSpan({ start: 750, end: 2300 }, chunk, at, pageOfWord)).toEqual({
			page: 4,
			pages: 16,
		});
	});

	it("follow a turn", () => {
		const span = { start: 1000, end: 2000 };
		expect(pagesInSpan(span, chunk, { page: 0, pages: 10 }, pageOfWord)?.page).toBe(1);
		expect(pagesInSpan(span, chunk, { page: 1, pages: 10 }, pageOfWord)?.page).toBe(2);
	});

	it("are unknown while the screen on show lies outside the span, as right after a turn", () => {
		const span = { start: 1200, end: 1400 };
		expect(pagesInSpan(span, chunk, { page: 1, pages: 10 }, pageOfWord)).toBeNull();
		expect(pagesInSpan(span, chunk, { page: 4, pages: 10 }, pageOfWord)).toBeNull();
		expect(pagesInSpan(span, chunk, { page: 3, pages: 10 }, pageOfWord)?.page).toBe(2);
	});

	it("are unknown before a chunk is shown or for a span outside it", () => {
		const at = { page: 0, pages: 10 };
		expect(pagesInSpan({ start: 0, end: 10 }, null, at, pageOfWord)).toBeNull();
		expect(pagesInSpan({ start: 2000, end: 2500 }, chunk, at, pageOfWord)).toBeNull();
	});
});
