import { expect, type Page, test } from "@playwright/test";
import { type HarnessWindow, openHarness, wordsOnPage } from "./helpers/layout-harness";
import { touchSwipe } from "./helpers/touch";

/**
 * A right-to-left book in page mode reads its columns from the right, and its
 * next page lies to the left: the left side, the left arrow and a swipe to the
 * right turn on (LESE-335).
 */

const WORDS = 3000;

/** The left edge of a word's first box, by its `w<index>` token. */
function leftOf(page: Page, word: number) {
	return page.evaluate((w) => {
		const root = document.querySelector(".lf-reader") as Node;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = (node.textContent ?? "").search(new RegExp(`\\bw${w}\\b`));
			if (at < 0) continue;
			range.setStart(node, at);
			range.setEnd(node, at + `w${w}`.length);
			return range.getClientRects()[0]?.left ?? null;
		}
		return null;
	}, word);
}

const where = (page: Page) =>
	page.evaluate(
		() =>
			(window as unknown as HarnessWindow).harness.layout.where() as {
				page: number;
				pages: number;
			},
	);

async function openRtl(page: Page, columns: string, extra: Record<string, number> = {}) {
	const params = { mode: "page", anim: 0, sections: 2, words: WORDS, columns, rtl: 1, ...extra };
	await openHarness(page, params);
	await page.locator(".lf-pages").focus();
}

test.describe("a right-to-left book in page mode (LESE-335)", () => {
	for (const columns of ["2", "3"]) {
		test(`${columns} columns run from the right, and the left side reads on`, async ({ page }) => {
			await page.setViewportSize({ width: 1600, height: 800 });
			await openRtl(page, columns);
			const first = await wordsOnPage(page);
			expect(first.length).toBeGreaterThan(0);
			const start = first[0];
			const last = first[first.length - 1];
			expect(await leftOf(page, start)).toBeGreaterThan((await leftOf(page, last)) ?? 0);

			await page.keyboard.press("ArrowLeft");
			const next = await wordsOnPage(page);
			expect((await where(page)).page).toBe(1);
			expect(next[0]).toBeGreaterThan(last);

			await page.keyboard.press("ArrowRight");
			expect(await wordsOnPage(page)).toEqual(first);

			const box = await page.locator(".lf-pages").boundingBox();
			if (!box) throw new Error("No page view");
			await page.mouse.click(box.x + box.width * 0.1, box.y + box.height / 2);
			expect(await wordsOnPage(page)).toEqual(next);
			await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2);
			expect(await wordsOnPage(page)).toEqual(first);
		});
	}

	test("the place stays when the column count switches", async ({ page }) => {
		await page.setViewportSize({ width: 1600, height: 800 });
		await openRtl(page, "auto");
		for (let k = 0; k < 4; k++) await page.keyboard.press("ArrowLeft");
		const kept = (await wordsOnPage(page))[0];
		const pages = async () => (await where(page)).pages;
		const spread = await pages();
		await page.setViewportSize({ width: 700, height: 800 });
		await expect.poll(pages).not.toBe(spread);
		expect(await wordsOnPage(page)).toContain(kept);
		await page.setViewportSize({ width: 1600, height: 800 });
		await expect.poll(pages).toBe(spread);
		expect(await wordsOnPage(page)).toContain(kept);
	});

	test("a swipe to the right reads on, and one to the left goes back", async ({ page }) => {
		await page.setViewportSize({ width: 1600, height: 800 });
		await openRtl(page, "2", { input: 1 });
		const first = await wordsOnPage(page);
		const box = await page.locator(".lf-pages").boundingBox();
		if (!box) throw new Error("No page view");
		const y = box.y + box.height / 2;
		await touchSwipe(page, box.x + box.width * 0.4, box.x + box.width * 0.6, y);
		await expect.poll(async () => (await where(page)).page).toBe(1);
		expect((await wordsOnPage(page))[0]).toBeGreaterThan(first[first.length - 1]);
		await touchSwipe(page, box.x + box.width * 0.6, box.x + box.width * 0.4, y);
		await expect.poll(async () => (await where(page)).page).toBe(0);
		expect(await wordsOnPage(page)).toEqual(first);
	});

	test("a chunk past the transform limit scrolls the clip the right-to-left way", async ({
		page,
	}) => {
		// A low window: more columns to one chunk, past the limit.
		await page.setViewportSize({ width: 1600, height: 400 });
		await openRtl(page, "2", { words: 12_000, chunk: 12_000 });
		await expect(page.locator(".lf-pages-clip")).toHaveAttribute("data-move", "scroll");
		const first = await wordsOnPage(page);
		await page.keyboard.press("ArrowLeft");
		const next = await wordsOnPage(page);
		expect(next.length).toBeGreaterThan(0);
		expect(next[0]).toBeGreaterThan(first[first.length - 1]);
		await page.keyboard.press("ArrowRight");
		expect(await wordsOnPage(page)).toEqual(first);
		await page.evaluate(() => {
			const { layout } = (window as unknown as HarnessWindow).harness;
			while (layout.where().page < layout.where().pages - 1) layout.turn(1, true);
		});
		expect((await wordsOnPage(page)).length, "the chunk's last page is drawn").toBeGreaterThan(0);
	});
});
