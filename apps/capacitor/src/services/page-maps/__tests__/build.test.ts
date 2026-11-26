import { describe, expect, it } from "vitest";
import { assertPageMap, buildPageMap, pageLocator, wordsOf } from "../build";

const VOCABULARY =
	"river stone light quiet morning garden letter window paper silver orchard harbor".split(" ");

/** A small seeded generator, so a failing case can be run again. */
function random(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
		return state / 2 ** 31;
	};
}

function pagesOf(seed: number, pageCount: number): string[] {
	const next = random(seed);
	return Array.from({ length: pageCount }, () => {
		const words = Array.from(
			{ length: 20 + Math.floor(next() * 200) },
			() => VOCABULARY[Math.floor(next() * VOCABULARY.length)],
		);
		return words.join(" ");
	});
}

/** As the PDF importers make a book's text from its pages. */
const contentOf = (pages: string[]) => pages.join("\n\n").trim();

function linkPages(pages: string[], leads = pages, version: 1 | 2 = 2) {
	const words = wordsOf(contentOf(pages), version);
	return { words, map: buildPageMap(words, leads, version) };
}

function firstWords(pages: string[], version: 1 | 2 = 2): number[] {
	let at = 0;
	return pages.map((page) => {
		const start = at;
		at += wordsOf(page, version).length;
		return start;
	});
}

describe("page map", () => {
	it("links every page of a PDF with text to its first word, which is on that page", () => {
		for (const seed of [1, 7, 42, 1234, 99_999]) {
			const pages = pagesOf(seed, 40);
			const { map } = linkPages(pages);
			expect(map.starts, `seed ${seed}`).toEqual(firstWords(pages));
			const pageOf = pageLocator(map);
			expect(map.starts.map((start) => pageOf(start as number))).toEqual(
				pages.map((_, page) => page),
			);
		}
	});

	it("leaves only the page whose text is not in the book unlinked", () => {
		const pages = pagesOf(3, 12);
		const leads = [...pages];
		leads[5] = "zebra quantum walrus xylophone kumquat";
		const { map } = linkPages(pages, leads);
		expect(map.status.filter((s) => s === "unlinked")).toHaveLength(1);
		expect(map.starts[5]).toBeNull();
		expect(map.starts.filter((s) => s !== null)).toEqual(
			firstWords(pages).filter((_, i) => i !== 5),
		);
	});

	it("leaves a figure-only page without text unlinked and the next page linked", () => {
		const pages = ["The opening page has its words.", "", "After the figure the text goes on."];
		const { map } = linkPages(pages);
		expect(map.status).toEqual(["lead", "unlinked", "lead"]);
		expect(map.starts).toEqual([0, null, 6]);
	});

	it("links the page after a word hyphenated across the page break", () => {
		const pages = [
			"A sentence that breaks a long exam-",
			"ple across the page and goes on to the end.",
		];
		const { words, map } = linkPages(pages);
		expect(words[map.starts[1] as number]).toBe("ple");
	});

	it("finds a page whose shown text opens with a running header the book's text lacks", () => {
		const pages = pagesOf(11, 8);
		const leads = pages.map((page, i) => `Chapter Two ${i + 1} ${page}`);
		const { map } = linkPages(pages, leads);
		expect(map.starts).toEqual(firstWords(pages));
		expect(map.status.every((s) => s === "aligned")).toBe(true);
	});

	it("links the pages of two columns read line by line the same way as the book's text", () => {
		const left = ["Left column first line", "left column second line"];
		const right = ["right column first line", "right column second line"];
		const interleaved = left.flatMap((line, i) => [line, right[i]]).join("\n");
		const pages = ["Title page words here", interleaved, "The last page words"];
		const { map } = linkPages(pages);
		expect(map.starts).toEqual(firstWords(pages));
	});

	it("matches case, punctuation and accents the renderer reads differently", () => {
		const pages = [
			"Café naïve: the first page.",
			"Second page begins, quietly, here and there again.",
		];
		const leads = ["cafe naive the first page", "SECOND PAGE BEGINS QUIETLY HERE AND THERE AGAIN"];
		expect(linkPages(pages, leads).map.starts).toEqual(firstWords(pages));
	});

	it("never links back to an earlier repeat of a page's words", () => {
		const repeated = "the same opening words of every chapter page again";
		const pages = [repeated, `${repeated} one`, `${repeated} two`];
		const { map } = linkPages(pages);
		expect(map.starts).toEqual(firstWords(pages));
	});

	it("counts the same words under either tokenizer version", () => {
		const pages = ["Don't stop—now the em-dash page.", "Twenty-one words on the second page here."];
		for (const version of [1, 2] as const) {
			const { map } = linkPages(pages, pages, version);
			expect(map.starts, `v${version}`).toEqual(firstWords(pages, version));
		}
	});

	it("rejects a map whose starts fall back, leave the book or disagree with their status", () => {
		expect(() =>
			assertPageMap({ starts: [0, 5, 3], status: ["lead", "lead", "lead"] }, 10),
		).toThrow(/not after/);
		expect(() => assertPageMap({ starts: [0, 12], status: ["lead", "lead"] }, 10)).toThrow(
			/outside/,
		);
		expect(() => assertPageMap({ starts: [0, null], status: ["lead", "lead"] }, 10)).toThrow(
			/is lead with start null/,
		);
		expect(() =>
			assertPageMap({ starts: [0, null, 4], status: ["lead", "unlinked", "aligned"] }, 10),
		).not.toThrow();
	});

	it("places a word before the first linked page on no page", () => {
		const pageOf = pageLocator({ starts: [null, 4, 9], status: ["unlinked", "lead", "lead"] });
		expect(pageOf(0)).toBeNull();
		expect(pageOf(4)).toBe(1);
		expect(pageOf(8)).toBe(1);
		expect(pageOf(100)).toBe(2);
	});
});
