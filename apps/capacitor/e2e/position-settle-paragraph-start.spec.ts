import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, seedBigBook } from "./helpers/big-book";
import { openBookFromLibrary } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * Scroll ticks record the start of the paragraph at the top as the position,
 * so a settle on a paragraph's first word (or anywhere in a figure rendered
 * above a paragraph) matches the tick. These settles must still save, without
 * waiting for the flush on leaving the reader. The save-and-reload case is in
 * position-smoke.spec.ts.
 */

const SETTLE_WAIT_MS = 5000;

async function openBigBook(page: Page) {
	await seedBigBook(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
}

/** The first word of "Paragraph <n>". */
const paragraphStartWord = (page: Page, n: number) =>
	reader.wordPositionOf(page, `Paragraph ${n} contains`);

/** Wheels so the top of `selector`'s element sits `offsetPx` below the reader's top edge (negative: above it). */
const scrollElementToTop = (page: Page, selector: string, offsetPx = 0) =>
	reader.wheelTargetTo(page, page.locator(selector), "top", offsetPx);

/** Wheels so the line of "Paragraph <n>"'s first word sits `offsetPx` below the top edge. */
const scrollParagraphToTop = (page: Page, n: number, offsetPx = 0) =>
	reader.wheelWordTo(page, `Paragraph ${n} contains`, "top", offsetPx);

async function expectSettleSaves(page: Page, before: number, word: number) {
	await reader.waitForSaveAbove(page, before, SETTLE_WAIT_MS);
	expect(await reader.lastSavedWord(page)).toBe(word);
}

test("consecutive settles on paragraph starts each save", async ({ page }) => {
	await openBigBook(page);
	const third = await paragraphStartWord(page, 3);
	const sixth = await paragraphStartWord(page, 6);

	let before = await reader.saveCount(page);
	await scrollParagraphToTop(page, 3);
	await expectSettleSaves(page, before, third);

	before = await reader.saveCount(page);
	await scrollParagraphToTop(page, 6);
	await expectSettleSaves(page, before, sixth);
});

test("a settle with the top edge inside a figure saves the paragraph after it", async ({
	page,
}) => {
	await openBigBook(page);
	const figure = 'img.lf-image[alt="Figure 15"]';
	for (let i = 0; i < 40 && (await page.locator(figure).count()) === 0; i++) {
		const settles = await reader.settleCount(page);
		await reader.wheel(page, 600);
		await reader.waitForSettleAbove(page, settles);
	}
	await scrollElementToTop(page, figure, 200);
	// Every settle so far, and its save if any, is done before saves are counted.
	await reader.waitPositionQuiet(page);
	const expected = await paragraphStartWord(page, 15);
	const before = await reader.saveCount(page);

	await scrollElementToTop(page, figure, -10);

	await expectSettleSaves(page, before, expected);
});

test("a settle mid-paragraph saves the top word", async ({ page }) => {
	await openBigBook(page);
	const start = await paragraphStartWord(page, 3);
	const next = await paragraphStartWord(page, 4);
	const before = await reader.saveCount(page);

	await scrollParagraphToTop(page, 3, -40);
	// The wheel lands asynchronously: read the top word once the paragraph sits
	// where the wheel was meant to put it.
	await expect
		.poll(async () => Math.abs((await reader.wordLineOffsetFromTop(page, start)) + 40))
		.toBeLessThanOrEqual(1);
	const expected = await reader.scrollModeTopWord(page);
	expect(expected).toBeGreaterThan(start);
	expect(expected).toBeLessThan(next);

	await expectSettleSaves(page, before, expected);
});

// LESE-309: a move and back saves a word the view does not rest on.
test.fixme("scrolling away and settling back on the saved word saves nothing", async ({ page }) => {
	await openBigBook(page);
	const start = await paragraphStartWord(page, 3);
	const before = await reader.saveCount(page);
	await scrollParagraphToTop(page, 3);
	await expectSettleSaves(page, before, start);

	// Two separate scrolls, 40px away and back, within one scroll-end debounce: in
	// the page in one go (a wheel event marks them as the reader's), as two real
	// wheels with round trips between can take longer than the debounce.
	await reader.expectSettledWithoutSave(page, () =>
		page.evaluate(async () => {
			const list = document.querySelector("[data-testid=labs-reader-text] .lf-scroll");
			if (!list) throw new Error("No reader scroller");
			const resting = list.scrollTop;
			list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
			list.scrollTop = resting + 40;
			await new Promise(requestAnimationFrame);
			list.scrollTop = resting;
		}),
	);
	expect(await reader.scrollModeTopWord(page)).toBe(start);
});
