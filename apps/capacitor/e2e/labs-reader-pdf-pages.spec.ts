import { buildPdf } from "@lesefluss/book-import/test-fixtures/build-pdf";
import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, resetStorage } from "./helpers/seed";
import { PHONE } from "./position/fixtures";

/**
 * A PDF's original pages in the new reader, through the dev-only `?view=pages`
 * entry: real pdf.js on a real file, and not one position written.
 */
test.use({ viewport: PHONE });

const TITLE = "Printed Pages";
const PAGES = 4;

type PagesWindow = Window & {
	__lesefluss_e2e_readBookRow(id: string): Promise<{ wordPosition: number } | null>;
	__lesefluss_e2e_saveRequests?: number;
};

const saveRequests = (page: Page) =>
	page.evaluate(() => (window as unknown as PagesWindow).__lesefluss_e2e_saveRequests ?? 0);
const dbWord = (page: Page, id: string) =>
	page.evaluate(
		async (bookId) =>
			(await (window as unknown as PagesWindow).__lesefluss_e2e_readBookRow(bookId))?.wordPosition,
		id,
	);

async function importPdf(page: Page) {
	await resetStorage(page);
	await page.goto("/tabs/library");
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	const pdf = buildPdf({
		title: TITLE,
		pages: Array.from({ length: PAGES }, (_, p) => [
			[`Page ${p + 1} begins here.`, "A second line."],
		]),
	});
	await (await chooser).setFiles({
		name: "printed.pdf",
		mimeType: "application/pdf",
		buffer: Buffer.from(pdf),
	});
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 20_000 });
	await expect(page.locator(`[data-book-title="${TITLE}"]`)).toHaveCount(1, { timeout: 20_000 });
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await openBookFromLibrary(page, TITLE);
	const bookId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	return bookId;
}

const pageView = (page: Page) => page.getByTestId("labs-reader-pages");
const shownPage = (page: Page) => page.getByTestId("page-view-page");

test("a PDF opens on its pages, turns, and writes no position on open, resize or turn", async ({
	page,
}) => {
	const bookId = await importPdf(page);
	const before = await dbWord(page, bookId);

	await page.goto(`/tabs/reader/${bookId}?view=pages`);
	// The full navigation starts a new document, so its count starts here.
	const requests = await saveRequests(page);
	await expect(shownPage(page)).toHaveAttribute("aria-label", `Page 1 of ${PAGES}`);
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	await expect(page.locator("canvas")).toHaveCount(1);

	await page.setViewportSize({ width: 800, height: 600 });
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn");
	await page.setViewportSize(PHONE);

	await page.keyboard.press("ArrowRight");
	await expect(pageView(page)).toHaveAttribute("data-page", "2");
	await page.keyboard.press("End");
	await expect(shownPage(page)).toHaveAttribute("aria-label", `Page ${PAGES} of ${PAGES}`);
	const box = await pageView(page).boundingBox();
	if (!box) throw new Error("no page view");
	// Near the top, clear of the Previous page button at mid height: the tap zone itself.
	await page.mouse.click(box.x + 10, box.y + 40);
	await expect(pageView(page)).toHaveAttribute("data-page", String(PAGES - 1));
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });

	expect(await saveRequests(page)).toBe(requests);
	await page.getByRole("button", { name: /back/i }).first().click();
	await expect(pageView(page)).toHaveCount(0);
	expect(await dbWord(page, bookId)).toBe(before);
});

test("without the dev entry the same book opens as text", async ({ page }) => {
	const bookId = await importPdf(page);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(page.getByTestId("labs-reader-text")).toBeVisible({ timeout: 20_000 });
	await expect(pageView(page)).toHaveCount(0);
});
