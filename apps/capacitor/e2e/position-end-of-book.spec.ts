import { buildEpubBuffer, type EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { bigBookFixture } from "./helpers/big-book";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * TASK-174. Scroll mode saves the viewport-top word on scroll end and a
 * paragraph's first word on every scroll tick (flushed on leave). Neither may
 * move the saved position when the reader didn't:
 *  - near the end of a book the saved word can't reach the viewport top, so a
 *    scroll there (a layout clamp, the soft keyboard) must not save the earlier
 *    top word;
 *  - in a long paragraph its first word is far behind what is on screen, so
 *    leaving mid-scroll must not flush it.
 * Real moves, including backwards, must still save.
 */

const ONE_PARAGRAPH = "One Paragraph Test";
// The last paragraph of bigBookFixture() starts "Paragraph 60".
const LAST_PARAGRAPH_MARKER = "Paragraph 60";

function oneParagraphFixture(): EpubFixture {
	const sentences = Array.from(
		{ length: 200 },
		(_, i) => `Sentence ${i + 1} drifts along the river past the old mill.`,
	);
	return {
		title: ONE_PARAGRAPH,
		chapters: [{ id: "c1", href: "c1.htm", body: `<p>${sentences.join(" ")}</p>` }],
		navPoints: [{ label: "1: Start", href: "c1.htm" }],
	};
}

async function openSettled(page: Page, title: string): Promise<void> {
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
}

async function seedAndOpen(page: Page, fixture: EpubFixture, fileName: string): Promise<string> {
	const title = fixture.title ?? fileName;
	await resetStorage(page);
	await importEpubViaFilePicker(page, { buffer: await buildEpubBuffer(fixture), fileName, title });
	await openSettled(page, title);
	return title;
}

/** Move the reader's scroller by `dy` px without a user gesture, as a layout clamp does. */
async function shiftScroller(page: Page, dy: number): Promise<void> {
	await page.evaluate((delta) => {
		const el = document.querySelector<HTMLElement>("[data-testid=reader-text] .lf-scroll");
		if (!el) throw new Error("No scrollable reader container");
		const before = el.scrollTop;
		el.scrollTop += delta;
		if (el.scrollTop === before) throw new Error("Scroller did not move");
	}, dy);
}

async function readerScrollerAtEnd(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const el = document.querySelector<HTMLElement>("[data-testid=reader-text] .lf-scroll");
		return !!el && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
	});
}

/** Scroll and wait for the settle save it produces. */
async function wheelAndSettle(page: Page, deltaY: number): Promise<number> {
	const savePending = reader.waitForNextSave(page);
	await reader.wheel(page, deltaY);
	await savePending;
	return reader.lastSavedWord(page);
}

/** Scroll to the very end. The virtual list measures tall items (a trailing
 *  figure) only once they mount, so the end can move after the first wheel. */
async function wheelToEnd(page: Page): Promise<void> {
	await expect
		.poll(
			async () => {
				await reader.wheel(page, 100_000);
				return readerScrollerAtEnd(page);
			},
			{ timeout: 10_000 },
		)
		.toBe(true);
}

/** Scroll to the end and tap the last paragraph, saving a word that can't reach the viewport top. */
async function saveAtLastParagraph(page: Page): Promise<number> {
	await wheelToEnd(page);
	await reader.waitPositionQuiet(page);
	const word = await reader.wordPositionOf(page, LAST_PARAGRAPH_MARKER);
	const tapSave = reader.waitForNextSave(page);
	await reader.clickWord(page, LAST_PARAGRAPH_MARKER);
	await tapSave;
	expect(await reader.lastSavedWord(page)).toBe(word);
	return word;
}

/** Leave the reader, wait until its unmount flush, if any, has committed, and return the saved word. */
async function leaveReader(page: Page): Promise<number | undefined> {
	const bookId = await reader.leaveFlushed(page);
	return (await reader.savedRow(page, bookId))?.wordPosition;
}

/** Leave, then reopen and check the DB position is still `word` (it restores into view). */
async function expectSavedAfterLeaving(page: Page, title: string, word: number): Promise<void> {
	expect(await leaveReader(page)).toBe(word);
	await openSettled(page, title);
	await expect.poll(() => reader.isWordInView(page, word), { timeout: 10_000 }).toBe(true);
}

/**
 * Ends the anchor hold a reopen at the saved word leaves, with real input to the
 * scroller's bottom, so the clamps below reach the settle rule this spec is about
 * instead of being corrected by the hold. The reopen stops where the text ends,
 * above the end block, so the wheel scrolls through the block first.
 */
async function endHoldAtBottom(page: Page) {
	await wheelToEnd(page);
	await reader.waitPositionQuiet(page);
}

/** Runs `clamp`, then checks the settle rule ran for it and decided not to save. */

test("a page-sized figure after the last paragraph does not move the saved position", async ({
	page,
}) => {
	const title = await seedAndOpen(page, bigBookFixture({ trailingFigure: true }), "trail.epub");
	await wheelToEnd(page);
	await expect(page.locator('img.lf-image[alt="Endpiece"]')).toBeInViewport();
	// Back up just enough to tap the last paragraph without an auto-scroll, with
	// an earlier word at the top so the scroll's own settle doesn't save it. How
	// far depends on the end block's height, so step until both hold.
	const word = await reader.wordPositionOf(page, LAST_PARAGRAPH_MARKER);
	await expect
		.poll(
			async () => {
				const inView = await reader.isWordInView(page, word);
				if (inView && (await reader.scrollModeTopWord(page)) < word) return true;
				await reader.wheel(page, -200);
				return false;
			},
			{ timeout: 10_000 },
		)
		.toBe(true);
	await reader.waitPositionQuiet(page);
	const tapSave = reader.waitForNextSave(page);
	await reader.clickWord(page, LAST_PARAGRAPH_MARKER);
	await tapSave;
	expect(await reader.lastSavedWord(page)).toBe(word);

	// With the figure filling the bottom of the view the saved word can sit
	// above the cutoff: neither the settle nor the tick may replace it.
	await wheelToEnd(page);
	await reader.waitPositionQuiet(page);
	await expectSavedAfterLeaving(page, title, word);
});

test("a scroll that doesn't move the view near the end of the book keeps the saved position", async ({
	page,
}) => {
	const title = await seedAndOpen(page, bigBookFixture(), "big.epub");
	const saved = await saveAtLastParagraph(page);
	await leaveReader(page);
	await openSettled(page, title);
	await endHoldAtBottom(page);

	await reader.expectSettledWithoutSave(page, async () => {
		await shiftScroller(page, -1);
		await shiftScroller(page, 1);
	});

	await expectSavedAfterLeaving(page, title, saved);
});

test("a 1px clamp followed by the keyboard opening near the end keeps the saved position", async ({
	page,
}) => {
	const title = await seedAndOpen(page, bigBookFixture(), "big.epub");
	const saved = await saveAtLastParagraph(page);
	await leaveReader(page);
	await openSettled(page, title);

	// The device sequence: saving a highlight shrinks the content by 1px, which
	// clamps the scroller at the bottom, and the soft keyboard then shrinks the
	// viewport before that scroll's settle fires.
	const viewport = page.viewportSize();
	if (!viewport) throw new Error("No viewport size");
	await endHoldAtBottom(page);
	await reader.expectSettledWithoutSave(page, async () => {
		await shiftScroller(page, -1);
		await page.setViewportSize({ width: viewport.width, height: viewport.height - 370 });
	});
	await page.setViewportSize(viewport);
	await reader.waitPositionQuiet(page);

	await expectSavedAfterLeaving(page, title, saved);
});

// No settle is awaited: the taller view may clamp nothing (a full-page figure's max-height follows
// the view height), and the reader re-seeks the kept word without one (LESE-313).
test("the keyboard closing near the end keeps the saved position", async ({ page }) => {
	const title = await seedAndOpen(page, bigBookFixture(), "big.epub");
	const saved = await saveAtLastParagraph(page);
	await leaveReader(page);

	const viewport = page.viewportSize();
	if (!viewport) throw new Error("No viewport size");
	await page.setViewportSize({ width: viewport.width, height: viewport.height - 300 });
	await openSettled(page, title);
	await endHoldAtBottom(page);
	await page.setViewportSize(viewport);
	await reader.waitPositionQuiet(page);

	await expectSavedAfterLeaving(page, title, saved);
});

test("scrolling up and straight back to the end keeps the saved position", async ({ page }) => {
	const title = await seedAndOpen(page, bigBookFixture(), "big.epub");
	const saved = await saveAtLastParagraph(page);
	await leaveReader(page);
	await openSettled(page, title);

	// Both moves land within one scroll-end debounce, so there is a single settle
	// at the same offset, after ticks passed through earlier paragraphs. Done in
	// the page in one go (a wheel event marks it as the reader's), as two real
	// wheels with round trips between can take longer than the debounce.
	await reader.expectSettledWithoutSave(page, () =>
		page.evaluate(async () => {
			const list = document.querySelector("[data-testid=reader-text] .lf-scroll");
			if (!list) throw new Error("No reader scroller");
			list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -600 }));
			list.scrollTop -= 600;
			await new Promise(requestAnimationFrame);
			list.scrollTop = list.scrollHeight;
		}),
	);

	await expectSavedAfterLeaving(page, title, saved);
});

test("leaving mid-scroll in a long paragraph never saves the paragraph start", async ({ page }) => {
	const title = await seedAndOpen(page, oneParagraphFixture(), "one-paragraph.epub");
	const settled = await wheelAndSettle(page, 2000);
	expect(settled).toBeGreaterThan(0);

	// A small forward scroll, then leave before it settles. Two frames let the
	// scroll event reach the reader; the leave flushes the word it scrolled to,
	// never the paragraph's start (word 0).
	await reader.wheel(page, 80);
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	const top = await reader.scrollModeTopWord(page);
	expect(top).toBeGreaterThanOrEqual(settled);

	await expectSavedAfterLeaving(page, title, top);
});

test("scrolling back saves the earlier position, also when leaving mid-scroll", async ({
	page,
}) => {
	const title = await seedAndOpen(page, bigBookFixture(), "big.epub");

	// Each step leaves the reader, whose flush writes the current word if it moved.
	await reader.wheel(page, 2500);
	await reader.waitPositionQuiet(page);
	const ahead = (await leaveReader(page)) ?? 0;

	await openSettled(page, title);
	await reader.wheel(page, -800);
	await reader.waitPositionQuiet(page);
	const back = (await leaveReader(page)) ?? Number.POSITIVE_INFINITY;
	expect(back).toBeLessThan(ahead);

	await openSettled(page, title);
	await reader.wheel(page, -800);
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	expect(await leaveReader(page)).toBeLessThan(back);
});
