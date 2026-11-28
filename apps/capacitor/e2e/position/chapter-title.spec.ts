import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import {
	firstVisibleWord,
	type HarnessWindow,
	openHarness,
	wordsOnPage,
} from "../helpers/layout-harness";
import { openPositionHarness, PHONE, rest, saves } from "./fixtures";

/**
 * A book an old import stored without markup: the renderer adds each chapter's title above the
 * chapter's first paragraph, and the title holds no word (§17 C2).
 */
const WORDS = 3000;
const START = 20 * WORDS + 40;

type TitleWindow = HarnessWindow & {
	harness: {
		api: { goToWord(word: number): void };
		chapters: { title: string; startWord: number }[];
		controller: { readFromHere(): void };
	};
};

async function open(page: Page, mode: "scroll" | "page") {
	const params = { sections: 60, words: WORDS, start: START, mode, titles: 1 };
	if (mode === "scroll") return openPositionHarness(page, params);
	await openHarness(page, params);
	await page.waitForTimeout(700);
}

const chapter = (page: Page, index: number) =>
	page.evaluate((i) => (window as unknown as TitleWindow).harness.chapters[i], index);

const goTo = (page: Page, word: number) =>
	page.evaluate((w) => (window as unknown as TitleWindow).harness.api.goToWord(w), word);

/** The added title's top and the top of the word under it, from the view's top edge. */
const titleAndWordTops = (page: Page, title: string, word: number) =>
	page.evaluate(
		([name, w]) => {
			const view = (
				document.querySelector(".lf-scroll") ?? document.querySelector(".lf-pages-clip")
			)?.getBoundingClientRect();
			const heading = [...document.querySelectorAll(".lf-chapter-title")].find(
				(h) => h.textContent === name && h.getClientRects().length > 0,
			);
			if (!view || !heading) return null;
			const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
			const walker = document.createTreeWalker(
				document.querySelector(".lf-reader") as Node,
				NodeFilter.SHOW_TEXT,
			);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				const match = token.exec(node.textContent ?? "");
				if (!match) continue;
				const range = document.createRange();
				const at = match.index + match[1].length;
				range.setStart(node, at);
				range.setEnd(node, at + `w${w}`.length);
				const rect = range.getClientRects()[0];
				if (!rect) return null;
				return {
					title: heading.getBoundingClientRect().top - view.top,
					titleBottom: heading.getBoundingClientRect().bottom - view.top,
					word: rect.top - view.top,
					viewHeight: view.height,
				};
			}
			return null;
		},
		[title, word] as const,
	);

test.describe("an added chapter title", () => {
	test.use({ viewport: PHONE });

	test("C2: a contents jump to a chapter whose title the importer added shows that title at the top of the scroll view, the chapter's first word under it; Read from here saves that word", async ({
		page,
	}) => {
		await open(page, "scroll");
		const target = await chapter(page, 40);
		expect(target.title).toBe("Chapter 41");
		expect(target.startWord).toBe(40 * WORDS);
		await goTo(page, target.startWord);
		await rest(page);

		const tops = await titleAndWordTops(page, target.title, target.startWord);
		if (!tops) throw new Error("the added title is not drawn");
		expect(Math.abs(tops.title), "the title at the top ±2 px").toBeLessThanOrEqual(2);
		expect(tops.word, "the chapter's first word under the title").toBeGreaterThanOrEqual(
			tops.titleBottom - 1,
		);
		expect(await firstVisibleWord(page), "no word of the chapter before is in view").toBe(
			target.startWord,
		);
		expect(await saves(page), "the jump browses").toEqual([]);

		await page.waitForTimeout(1000);
		const later = await titleAndWordTops(page, target.title, target.startWord);
		expect(
			Math.abs(later?.title ?? Number.NaN),
			"still at the top a second later",
		).toBeLessThanOrEqual(2);

		await page.evaluate(() => (window as unknown as TitleWindow).harness.controller.readFromHere());
		expect(await saves(page)).toEqual([{ word: target.startWord, source: "browse" }]);
	});

	test("C2: in the page layout the jump's page opens with the added title, the chapter's first word under it", async ({
		page,
	}) => {
		await open(page, "page");
		const target = await chapter(page, 40);
		await goTo(page, target.startWord);
		await page.waitForTimeout(700);

		const tops = await titleAndWordTops(page, target.title, target.startWord);
		if (!tops) throw new Error("the added title is not drawn");
		expect(tops.title, "the title is on the page").toBeGreaterThanOrEqual(0);
		expect(tops.word, "the chapter's first word under the title").toBeGreaterThanOrEqual(
			tops.titleBottom - 1,
		);
		const words = await wordsOnPage(page);
		expect(words[0], "the page starts with the chapter").toBe(target.startWord);
		expect(await saves(page)).toEqual([]);
	});
});
