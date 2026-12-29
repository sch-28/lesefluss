import { buildPdf } from "@lesefluss/book-import/test-fixtures/build-pdf";
import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, resetStorage } from "./helpers/seed";
import { PHONE } from "./position/fixtures";

/**
 * A PDF's original pages in the reader, picked in Aa: real pdf.js on a real
 * file, linked to the book's words, and only a turn writes the position.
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
	await openBookFromLibrary(page, TITLE);
	const bookId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	// One page at a time: the default follows the text pagination setting, Scroll here.
	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "single"),
		bookId,
	);
	// The book opened as pages before the layout was set.
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(page.getByTestId("reader-pages")).toBeVisible({ timeout: 20_000 });
	return bookId;
}

type MapRow = { starts: string; page_status: string; content_rev: number };

const mapRow = async (page: Page, bookId: string): Promise<MapRow | null> =>
	(
		(await page.evaluate(
			(sql) => window.__lesefluss_e2e_db?.query(sql),
			`SELECT starts, page_status, content_rev FROM book_page_maps WHERE book_id = '${bookId}'`,
		)) as MapRow[] | undefined
	)?.[0] ?? null;

// Each fixture page is "Page N begins here. A second line.": seven words.
const FIRST_WORDS = Array.from({ length: PAGES }, (_, p) => p * 7);

/** The book's row and its reading sessions, as stored: what no open, switch or resize may change. */
const storedRow = (page: Page, bookId: string) =>
	page.evaluate(async (id) => {
		const db = window.__lesefluss_e2e_db;
		const book = await db?.query(`SELECT * FROM books WHERE id = '${id}'`);
		const sessions = await db?.query(
			`SELECT COUNT(*) AS n FROM reading_sessions WHERE book_id = '${id}'`,
		);
		return JSON.stringify({ book, sessions });
	}, bookId);

const showPages = (page: Page, bookId: string) =>
	page.evaluate(
		(id) => localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view: "pages" })),
		bookId,
	);

async function pickView(page: Page, name: "Text" | "Original PDF") {
	await page.getByRole("button", { name: "Appearance" }).click();
	await page.getByRole("group", { name: "Read as" }).getByRole("radio", { name }).click();
	await page.keyboard.press("Escape");
}

const pageView = (page: Page) => page.getByTestId("reader-pages");
const shownPage = (page: Page) => page.getByTestId("page-view-page");

test("C9: a PDF opens on its pages, and writes no position on open or resize; C9d: a turn saves its page's first word", async ({
	page,
}) => {
	const bookId = await importPdf(page);
	await expect.poll(() => mapRow(page, bookId), { timeout: 20_000 }).not.toBeNull();
	const before = await storedRow(page, bookId);

	await showPages(page, bookId);
	await page.goto(`/tabs/reader/${bookId}`);
	// The full navigation starts a new document, so its count starts here.
	const requests = await saveRequests(page);
	await expect(shownPage(page)).toHaveAttribute("aria-label", `Page 1 of ${PAGES}`);
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	await expect(page.locator("canvas")).toHaveCount(1);

	await page.setViewportSize({ width: 800, height: 600 });
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn");
	await page.setViewportSize(PHONE);
	expect(await saveRequests(page)).toBe(requests);
	expect(await storedRow(page, bookId)).toBe(before);

	await page.keyboard.press("ArrowRight");
	await expect(pageView(page)).toHaveAttribute("data-page", "2");
	await expect.poll(() => dbWord(page, bookId)).toBe(FIRST_WORDS[1]);
	await page.keyboard.press("End");
	await expect(shownPage(page)).toHaveAttribute("aria-label", `Page ${PAGES} of ${PAGES}`);
	const box = await pageView(page).boundingBox();
	if (!box) throw new Error("no page view");
	// Near the top, clear of the Previous page button at mid height: the tap zone itself.
	await page.mouse.click(box.x + 10, box.y + 40);
	await expect(pageView(page)).toHaveAttribute("data-page", String(PAGES - 1));
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	await expect.poll(() => dbWord(page, bookId)).toBe(FIRST_WORDS[PAGES - 2]);
});

test("C9b: Pages, Text and back to Pages, twice, leaves the saved row and its sessions byte-identical", async ({
	page,
}) => {
	const bookId = await importPdf(page);
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	await expect.poll(() => mapRow(page, bookId), { timeout: 20_000 }).not.toBeNull();
	const before = await storedRow(page, bookId);
	const requests = await saveRequests(page);
	for (let i = 0; i < 2; i++) {
		await pickView(page, "Text");
		await expect(page.getByTestId("reader-text")).toBeVisible({ timeout: 20_000 });
		await pickView(page, "Original PDF");
		await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	}
	expect(await saveRequests(page)).toBe(requests);
	await page.getByRole("button", { name: /back/i }).first().click();
	await expect(page.getByTestId("reader-shell")).toHaveCount(0);
	expect(await storedRow(page, bookId)).toBe(before);
});

test("an imported PDF opens as pages, and text picked in Aa reopens from the library as text", async ({
	page,
}) => {
	const bookId = await importPdf(page);
	await expect(pageView(page)).toHaveAttribute("data-page", "1", { timeout: 20_000 });
	await pickView(page, "Text");
	await expect(page.getByTestId("reader-text")).toBeVisible({ timeout: 20_000 });
	await page.getByRole("button", { name: /back/i }).first().click();
	await openBookFromLibrary(page, TITLE);
	await expect(page.getByTestId("reader-text")).toBeVisible({ timeout: 20_000 });
	await expect(pageView(page)).toHaveCount(0);
	expect(new URL(page.url()).pathname).toBe(`/tabs/reader/${bookId}`);
});

test("an imported PDF links every page to its first word", async ({ page }) => {
	const bookId = await importPdf(page);
	await expect.poll(() => mapRow(page, bookId), { timeout: 20_000 }).not.toBeNull();
	const row = (await mapRow(page, bookId)) as MapRow;
	expect(JSON.parse(row.starts)).toEqual(FIRST_WORDS);
	expect(JSON.parse(row.page_status)).toEqual(Array(PAGES).fill("lead"));
});

test("an older PDF links its pages on its first page view, writing no position", async ({
	page,
}) => {
	const bookId = await importPdf(page);
	await expect.poll(() => mapRow(page, bookId), { timeout: 20_000 }).not.toBeNull();
	await page.evaluate(
		(sql) => window.__lesefluss_e2e_db?.execute(sql),
		`DELETE FROM book_page_maps WHERE book_id = '${bookId}'`,
	);
	const before = await dbWord(page, bookId);
	await page.addInitScript(() => {
		new MutationObserver(() => {
			const text = document.querySelector('[data-testid="page-linking"]')?.textContent ?? "";
			if (text.startsWith("Preparing pages"))
				(window as { __sawPreparing?: boolean }).__sawPreparing = true;
		}).observe(document, { subtree: true, childList: true, characterData: true });
	});
	const sawPreparing = () =>
		page.evaluate(() => (window as { __sawPreparing?: boolean }).__sawPreparing === true);

	await showPages(page, bookId);
	await page.goto(`/tabs/reader/${bookId}`);
	const requests = await saveRequests(page);
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	await expect.poll(() => mapRow(page, bookId), { timeout: 20_000 }).not.toBeNull();
	expect(JSON.parse(((await mapRow(page, bookId)) as MapRow).starts)).toEqual(FIRST_WORDS);
	await expect(page.getByTestId("page-linking")).toHaveText("");
	expect(await sawPreparing()).toBe(true);
	expect(await saveRequests(page)).toBe(requests);
	expect(await dbWord(page, bookId)).toBe(before);

	await page.reload();
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 20_000 });
	await page.waitForTimeout(500);
	expect(await sawPreparing()).toBe(false);
});

test("f, a and c work on the pages as they do in the text (LESE-440.1)", async ({ page }) => {
	await importPdf(page);
	const fullscreen = () => page.evaluate(() => document.fullscreenElement !== null);

	await page.keyboard.press("f");
	await expect.poll(fullscreen).toBe(true);
	await page.keyboard.press("f");
	await expect.poll(fullscreen).toBe(false);

	await page.keyboard.press("a");
	const appearance = page.getByRole("dialog");
	await expect(appearance).toBeVisible();
	// An open sheet keeps the reader's keys to itself.
	await page.keyboard.press("f");
	expect(await fullscreen()).toBe(false);
	await page.keyboard.press("Escape");
	await expect(appearance).toBeHidden();

	// The key waits for the book's outline, as the icon does.
	await expect(page.locator('header [data-reader-action="contents"]')).toBeEnabled();
	await page.keyboard.press("c");
	await expect(page.getByRole("dialog", { name: "Contents" })).toBeVisible();
});
