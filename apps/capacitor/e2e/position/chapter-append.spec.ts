import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type HarnessWindow, openHarness } from "../helpers/layout-harness";
import {
	controllerWord,
	openPositionHarness,
	readingPace,
	rest,
	saves,
	sectionStart,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * Reading at the end of a chapter while the next one is put in below it
 * (LESE-92.22). A serial's next chapter is its own book, so inside one book
 * this is the layout building and placing the following section, and dropping
 * the one above at the cap, while the reader sits on the chapter's last lines.
 * None of it may move the kept word or save.
 */
const WORDS = 400;
const SECTIONS = 6;
const lastWordOf = (section: number) => sectionStart(section + 1, WORDS) - 1;
/** About two screens before the end of section 2, so section 3 is wanted below at once. */
const NEAR_END = lastWordOf(2) - 120;

type ScrollWindow = HarnessWindow & {
	harness: { layout: { mountedSections(): number[]; settled(): Promise<void> } };
};

const mounted = (page: Page) =>
	page.evaluate(() => (window as unknown as ScrollWindow).harness.layout.mountedSections());

test.describe("scroll: the next chapter goes in below", () => {
	test("placing it under the chapter's last lines keeps the word on top and saves nothing", async ({
		page,
	}) => {
		const open = (start: number) =>
			openPositionHarness(page, { sections: SECTIONS, words: WORDS, start, cap: 3 });
		await open(NEAR_END);
		// The oracle reads the first word of the top line; opening there makes it exact.
		const lineStart = await oracleTopWord(page);
		await open(lineStart);
		await rest(page);
		expect(await mounted(page)).toContain(3);
		expect(await oracleTopWord(page)).toBe(lineStart);
		expect(await controllerWord(page)).toBe(lineStart);
		expect(await saves(page)).toEqual([]);
	});

	test("reading on to the chapter's end while sections come and go never moves the kept word back", async ({
		page,
	}) => {
		await openPositionHarness(page, {
			sections: SECTIONS,
			words: WORDS,
			start: NEAR_END,
			cap: 3,
		});
		await rest(page);
		await page.mouse.move(195, 400);
		let kept = NEAR_END;
		for (let i = 0; i < 8; i++) {
			await readingPace(page);
			await page.mouse.wheel(0, 120);
			await rest(page);
			const top = await oracleTopWord(page);
			const word = await controllerWord(page);
			expect(word, `step ${i}: the kept word is the one on top`).toBe(top);
			expect(word, `step ${i}: reading on never goes back`).toBeGreaterThanOrEqual(kept);
			kept = word;
		}
		expect(kept, "the reader crossed into the next chapter").toBeGreaterThan(lastWordOf(2));
		const saved = (await saves(page)).map((s) => s.word);
		expect(saved, "saves only go forward").toEqual([...saved].sort((a, b) => a - b));
		expect(saved.at(-1)).toBe(kept);
	});
});

test.describe("page: the next chapter is built ahead", () => {
	test("the last page of a chapter stays put while the next one is laid out, and turning goes into it", async ({
		page,
	}) => {
		const last = lastWordOf(2) - 10;
		await openHarness(page, { sections: SECTIONS, words: WORDS, start: last, mode: "page" });
		await page.waitForTimeout(900);
		expect(await controllerWord(page)).toBe(last);
		expect(await saves(page)).toEqual([]);
		await page.evaluate(() =>
			(window as unknown as { harness: { layout: { turn(d: 1): void } } }).harness.layout.turn(1),
		);
		await page.waitForTimeout(900);
		const after = await controllerWord(page);
		expect(after).toBeGreaterThan(lastWordOf(2));
		expect((await saves(page)).map((s) => s.word)).toEqual([after]);
	});
});
