import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, openBigBookInPageMode, seedBigBook } from "./helpers/big-book";
import { applyRemoteSettings } from "./helpers/remote-settings";
import { openBookFromLibrary } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const PHONE = { width: 420, height: 900 };
/** A two-page spread, as in page-mode-spread.spec. */
const SPREAD = { width: 1280, height: 800 };

const band = (page: Page) => page.locator(".lf-ruler");

/** The ruler switch lives in Settings › Reader; a pull from another device flips it while the book is open. */
const setRuler = (page: Page, on: boolean) => applyRemoteSettings(page, { readerRuler: on });

/** Every word box in the reader's view: identical before and after means nothing reflowed or moved. */
async function wordBoxes(page: Page): Promise<string> {
	await reader.pageModeVisibleWords(page);
	return page.evaluate(() => {
		const words = window.__e2eWords;
		const frame = document.querySelector("[data-testid=labs-reader-text]")?.getBoundingClientRect();
		if (!words || !frame) throw new Error("reader not rendered");
		const shown = document.querySelector(".lf-scroll") ? null : words.pageWords();
		const inFrame: number[] = shown ?? [];
		if (!shown) {
			for (let w = Math.max(0, words.topWord() - 50); ; w++) {
				const b = words.box(w);
				if (!b || b.y > frame.bottom) break;
				if (b.y + b.height >= frame.top) inFrame.push(w);
			}
		}
		if (inFrame.length === 0) throw new Error("no word in the reader's view");
		return inFrame
			.map((w) => {
				const b = words.box(w);
				return `${w}:${b ? `${Math.round(b.x)},${Math.round(b.y)}` : "-"}`;
			})
			.join(";");
	});
}

/** Whether the visible band covers `word`'s line on screen. */
async function bandCoversWord(page: Page, word: number): Promise<boolean> {
	await reader.pageModeVisibleWords(page);
	return page.evaluate((word) => {
		const bandEl = document.querySelector<HTMLElement>(".lf-ruler");
		const fragments = window.__e2eWords?.fragments(word) ?? [];
		if (!bandEl || bandEl.hidden || fragments.length === 0) return false;
		const b = bandEl.getBoundingClientRect();
		const clip = (
			document.querySelector(".lf-pages-clip") ??
			document.querySelector("[data-testid=labs-reader-text]")
		)?.getBoundingClientRect();
		if (!clip) return false;
		const rects = fragments.filter((r) => {
			const x = (r.left + r.right) / 2;
			return x >= clip.left && x <= clip.right;
		});
		return rects.some((r) => r.top >= b.top - 1 && r.bottom <= b.bottom + 1);
	}, word);
}

async function openScrollMidChapter(page: Page) {
	await page.setViewportSize(PHONE);
	await seedBigBook(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	const savePending = reader.waitForNextSave(page);
	await reader.wheel(page, 2500);
	await savePending;
	await reader.waitPositionQuiet(page);
	return reader.scrollModeTopWord(page);
}

test("toggling the ruler mid-chapter in scroll mode moves nothing and saves nothing", async ({
	page,
}) => {
	const word = await openScrollMidChapter(page);
	const saves = await reader.saveRequestCount(page);
	const before = await wordBoxes(page);

	await setRuler(page, true);
	await expect(band(page)).toBeVisible();
	await reader.waitPositionQuiet(page);
	await setRuler(page, false);
	await expect(band(page)).toBeHidden();
	await reader.waitPositionQuiet(page);

	expect(await wordBoxes(page)).toBe(before);
	expect(await reader.lastSavedWord(page)).toBe(word);
	expect(await reader.saveRequestCount(page)).toBe(saves);
});

test("toggling the ruler mid-chapter in page mode keeps the page and saves nothing", async ({
	page,
}) => {
	await page.setViewportSize(PHONE);
	await openBigBookInPageMode(page);
	await reader.turnPages(page, 5);
	await reader.waitPositionQuiet(page);
	const word = await reader.pageModeFirstVisibleWord(page);
	const saved = await reader.lastSavedWord(page);
	const saves = await reader.saveRequestCount(page);
	const before = await wordBoxes(page);

	await setRuler(page, true);
	await expect(band(page)).toBeVisible();
	await reader.waitPositionQuiet(page);
	await setRuler(page, false);
	await reader.waitPositionQuiet(page);

	expect(await reader.pageModeFirstVisibleWord(page)).toBe(word);
	expect(await wordBoxes(page)).toBe(before);
	expect(await reader.lastSavedWord(page)).toBe(saved);
	expect(await reader.saveRequestCount(page)).toBe(saves);
});

test("taps and long presses reach the words under the ruler", async ({ page }) => {
	await openScrollMidChapter(page);
	await setRuler(page, true);
	const word = (await reader.scrollModeTopWord(page)) + 40;
	const box = await reader.boxOfWord(page, word);
	if (!box) throw new Error(`word ${word} is not drawn`);
	const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	await page.mouse.click(at.x, at.y);
	await expect.poll(() => reader.decoratedWords(page, "active")).toEqual([word]);
	await expect.poll(() => bandCoversWord(page, word)).toBe(true);
	const hit = await page.evaluate(({ x, y }) => {
		const el = document.elementFromPoint(x, y);
		return el?.closest("[data-testid=labs-reader-text]") && !el.closest("[data-nc]");
	}, at);
	expect(hit, "the point under the band hits the text, not the ruler").toBe(true);

	const now = (await reader.boxOfWord(page, word)) ?? box;
	const point = { x: now.x + now.width / 2, y: now.y + now.height / 2 };
	await reader.touchLongPressBetween(page, point, point);
	await expect.poll(() => reader.decoratedWords(page, "selection")).toContain(word);
	await expect(reader.selectionToolbar(page)).toBeVisible();
});

test("in page mode the ruler marks the reading line of the page a turn lands on", async ({
	page,
}) => {
	await page.setViewportSize(PHONE);
	await openBigBookInPageMode(page);
	await setRuler(page, true);
	await expect(band(page)).toBeVisible();
	const before = await reader.pageModeFirstVisibleWord(page);

	await page.keyboard.press("ArrowRight");
	await reader.waitPositionQuiet(page);

	const after = await reader.pageModeFirstVisibleWord(page);
	expect(after).not.toBe(before);
	await expect(band(page)).toBeVisible();
	await expect.poll(() => bandCoversWord(page, after)).toBe(true);
});

test("in a two-page spread the band marks one page only", async ({ page }) => {
	await page.setViewportSize(SPREAD);
	await openBigBookInPageMode(page);
	await setRuler(page, true);
	await expect(band(page)).toBeVisible();
	const clipWidth = await page
		.locator(".lf-pages-clip")
		.evaluate((el) => el.getBoundingClientRect().width);
	const bandWidth = (await band(page).boundingBox())?.width ?? 0;
	expect(bandWidth).toBeGreaterThan(0);
	expect(bandWidth).toBeLessThan(clipWidth * 0.6);
});

test("reopening after using the ruler in page mode restores the same first word", async ({
	page,
}) => {
	await page.setViewportSize(PHONE);
	await openBigBookInPageMode(page);
	await reader.turnPages(page, 3);
	await reader.waitPositionQuiet(page);
	const word = await reader.pageModeFirstVisibleWord(page);

	await setRuler(page, true);
	await applyRemoteSettings(page, { readerRulerLines: 2 });
	await expect(band(page)).toBeVisible();

	await reader.leaveFlushed(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await expect.poll(() => reader.pageModeFirstVisibleWord(page), { timeout: 10_000 }).toBe(word);
});
