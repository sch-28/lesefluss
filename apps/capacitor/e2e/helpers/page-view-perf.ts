import { expect, type Page } from "@playwright/test";
import { PAGE_VIEW_OPEN_MARK } from "../../src/reader/pages/page-view-mark";
import { resetStorage } from "./seed";

type PerfWindow = Window & { __firstDrawnAt?: number };

/**
 * Imports a file through the library's picker with the new reader on, opens it;
 * the import's time from the pick. A page book opens in page view, and a drawn
 * page there means its original is stored: a smaller file's original is kept
 * after its card shows, and a reload before that leaves the book without it.
 */
export async function importAndOpen(
	page: Page,
	file: { title: string; path: string },
	opensInPages = false,
): Promise<{ bookId: string; ms: number }> {
	await resetStorage(page);
	await page.goto("/tabs/library");
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	const start = Date.now();
	await (await chooser).setFiles(file.path);
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 180_000 });
	const card = page.locator(`[data-book-title="${file.title}"]`);
	await expect(card).toHaveCount(1, { timeout: 180_000 });
	const ms = Date.now() - start;
	await card.first().click();
	await page.waitForURL(/\/tabs\/reader\//);
	if (opensInPages)
		await expect(
			page.locator('[data-testid="page-view-page"][data-status="drawn"]').first(),
		).toBeVisible({ timeout: 60_000 });
	return { bookId: new URL(page.url()).pathname.split("/").at(-1) ?? "", ms };
}

/**
 * From the page view's dev mark (its open starts) until page 1 is drawn, so the
 * app's own boot on a full load does not count. `layout` is the book's page
 * layout on this device, set before the open.
 */
export async function timeFirstPage(
	page: Page,
	bookId: string,
	pageCount: number,
	layout?: "single" | "double" | "scroll",
): Promise<number> {
	const label = `Page 1 of ${pageCount}`;
	await page.addInitScript((label) => {
		const observer = new MutationObserver(() => {
			const drawn = document.querySelector(
				`[data-testid="page-view-page"][data-status="drawn"][aria-label="${label}"]`,
			);
			if (!drawn) return;
			(window as unknown as PerfWindow).__firstDrawnAt = performance.now();
			observer.disconnect();
		});
		observer.observe(document, { subtree: true, childList: true, attributes: true });
	}, label);
	await page.evaluate(
		({ id, layout }) => {
			localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view: "pages" }));
			if (layout) localStorage.setItem(`lesefluss:page-layout:${id}`, layout);
		},
		{ id: bookId, layout },
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(
		page.locator(`[data-testid="page-view-page"][aria-label="${label}"]`).first(),
	).toHaveAttribute("data-status", "drawn", { timeout: 60_000 });
	return page.evaluate((mark) => {
		const opened = performance.getEntriesByName(mark).at(-1);
		const drawnAt = (window as unknown as PerfWindow).__firstDrawnAt;
		if (!opened || drawnAt === undefined) throw new Error("no open mark or no drawn page 1");
		return drawnAt - opened.startTime;
	}, PAGE_VIEW_OPEN_MARK);
}

export async function collectGarbage(page: Page): Promise<void> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("HeapProfiler.collectGarbage");
	await cdp.detach();
}

export async function heapUsed(page: Page): Promise<number> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("HeapProfiler.collectGarbage");
	const { usedSize } = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
	await cdp.detach();
	return usedSize;
}
