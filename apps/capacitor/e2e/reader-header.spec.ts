import { expect, type Locator, type Page, test } from "@playwright/test";
import { CHAPTER_NOVEL_TITLE, seedChapterNovel } from "./helpers/chapter-novel";
import { openBookFromLibrary } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const header = (page: Page) => page.getByTestId("reader-shell").locator("header");

test.beforeEach(async ({ page }) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await seedChapterNovel(page);
	await openBookFromLibrary(page, CHAPTER_NOVEL_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
});

test("the reader title's line leaves room for descenders", async ({ page }) => {
	const title = header(page).locator("h1");
	const { lineHeight, fontSize } = await title.evaluate((el) => {
		const style = getComputedStyle(el);
		return {
			lineHeight: Number.parseFloat(style.lineHeight),
			fontSize: Number.parseFloat(style.fontSize),
		};
	});
	expect(lineHeight).toBeGreaterThanOrEqual(fontSize * 1.2);
});

test("on desktop the header and the progress bar span the window over a narrower text column", async ({
	page,
}) => {
	const column = await boxOf(page.locator(".lf-section"));
	expect(column.width).toBeLessThan(1920 / 2);
	for (const bar of [header(page), page.getByTestId("reader-scrub-bar")]) {
		const box = await boxOf(bar);
		expect([Math.round(box.x), Math.round(box.width)]).toEqual([0, 1920]);
	}
});

// Since LESE-296 the bars span the window on every width, so the header's buttons sit at the window's edges, not over the RSVP text.
test("in RSVP the header spans the window and the context text sits centred within the progress track", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1262, height: 606 });
	await reader.toggleRsvp(page);
	const context = page.locator(".rsvp-context-inline").first();
	await expect(context).toBeVisible();

	const head = await boxOf(header(page));
	expect([Math.round(head.x), Math.round(head.width)]).toEqual([0, 1262]);
	const text = await boxOf(context);
	const track = await boxOf(page.locator(".reader-progress-fill-track").first());
	const centre = (box: Box) => box.x + box.width / 2;
	expect(Math.abs(centre(text) - 1262 / 2)).toBeLessThanOrEqual(2);
	expect(Math.abs(centre(track) - 1262 / 2)).toBeLessThanOrEqual(2);
	expect(text.x).toBeGreaterThanOrEqual(track.x);
	expect(text.width).toBeLessThanOrEqual(track.width);
});

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
	const box = await locator.first().boundingBox();
	if (!box) throw new Error("not rendered");
	return box;
}

/** The top of the first and the bottom of the last line on the visible page or spread. */
async function textExtent(page: Page): Promise<{ top: number; bottom: number }> {
	await reader.pageModeVisibleWords(page);
	return page.evaluate(() => {
		const words = window.__e2eWords;
		const clip = document.querySelector(".lf-pages-clip")?.getBoundingClientRect();
		if (!words || !clip) throw new Error("no page shown");
		let top = Number.POSITIVE_INFINITY;
		let bottom = Number.NEGATIVE_INFINITY;
		for (const word of words.pageWords()) {
			for (const r of words.fragments(word)) {
				if (r.right <= clip.left || r.left >= clip.right) continue;
				top = Math.min(top, r.top);
				bottom = Math.max(bottom, r.bottom);
			}
		}
		return { top, bottom };
	});
}

for (const size of [
	{ width: 1262, height: 606 },
	{ width: 1920, height: 1080 },
	{ width: 2560, height: 1440 },
]) {
	test(`a page-mode spread at ${size.width}x${size.height} has its header and footer across the window and balanced room around its text`, async ({
		page,
	}) => {
		await page.setViewportSize(size);
		await reader.setPaginationStyle(page, "page");
		await reader.blurFocusedControl(page);
		await reader.pageModeFirstVisibleWord(page);

		await reader.showProgressBar(page);
		const head = await boxOf(header(page));
		const footer = await boxOf(reader.progressBar(page));
		for (const box of [head, footer]) {
			expect(Math.round(box.x)).toBe(0);
			expect(Math.round(box.width)).toBe(size.width);
		}
		await expect(
			reader.progressBar(page).getByRole("slider", { name: "Reading progress" }),
		).toBeVisible();

		const text = await textExtent(page);
		const above = text.top - (head.y + head.height);
		const below = footer.y - text.bottom;
		expect(above).toBeGreaterThan(8);
		expect(below).toBeGreaterThan(8);
		// A page holds whole lines, so up to one line of room is left over below.
		const lineHeight = await page
			.locator(".lf-section p")
			.first()
			.evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight));
		expect(Math.abs(above - below)).toBeLessThanOrEqual(lineHeight);
	});
}
