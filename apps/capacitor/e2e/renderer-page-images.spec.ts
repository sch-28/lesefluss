import { expect, type Page, test } from "@playwright/test";
import {
	type HarnessWindow,
	openHarness,
	sectionStart,
	wordsOnPage,
} from "./helpers/layout-harness";

/** LESE-258: an illustrated chapter in page layout, its images decoding after the first render. */
const WORDS = 3000;
const IMAGES = 24;

async function afterImagesLoad(page: Page) {
	await page.waitForFunction(() =>
		[...document.querySelectorAll<HTMLImageElement>(".lf-image")].every(
			(img) => img.src && img.complete,
		),
	);
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
	);
}

/** The relayouts of the same book without images: the first resize, the fonts. */
async function baseline(page: Page, start: number) {
	await openHarness(page, { mode: "page", sections: 6, words: WORDS, start, chunk: 800 });
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
	);
	return relayouts(page);
}

const relayouts = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.relayouts.count);
const keptWord = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.controller.kept().word);

test.describe("page layout images", () => {
	test("images whose box the stored size already holds relayout nothing as they decode", async ({
		page,
	}) => {
		const start = sectionStart(3, WORDS) + 1700;
		const without = await baseline(page, start);
		await openHarness(page, {
			mode: "page",
			sections: 6,
			words: WORDS,
			images: IMAGES,
			start,
			chunk: 800,
		});
		await afterImagesLoad(page);
		const count = await relayouts(page);
		console.log(`[perf] page-images declared: ${count} relayouts, ${without} without images`);
		expect(count).toBe(without);
		expect(await wordsOnPage(page)).toContain(start);
		expect(await keptWord(page)).toBe(start);
	});

	test("images that decode to another shape relayout once a frame and keep the kept word on screen", async ({
		page,
	}) => {
		const start = sectionStart(3, WORDS) + 1700;
		const without = await baseline(page, start);
		await openHarness(page, {
			mode: "page",
			sections: 6,
			words: WORDS,
			images: IMAGES,
			imagefit: "wrong",
			start,
			chunk: 800,
		});
		await afterImagesLoad(page);
		const count = await relayouts(page);
		console.log(`[perf] page-images wrong shape: ${count} relayouts, ${without} without images`);
		expect(count).toBeGreaterThan(without);
		expect(count).toBeLessThanOrEqual(without + 2);
		expect(await wordsOnPage(page)).toContain(start);
		expect(await keptWord(page)).toBe(start);
	});
});
