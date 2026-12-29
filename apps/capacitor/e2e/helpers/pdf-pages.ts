import { buildPdf } from "@lesefluss/book-import/test-fixtures/build-pdf";
import { expect, type Page } from "@playwright/test";
import { openBookFromLibrary, resetStorage } from "./seed";

const TITLE = "Wide Margins";
const LINES = Array.from({ length: 40 }, (_, i) => [
	{ x: 170, text: `Line ${i + 1}: the harbour was quiet all that morning.` },
]);
/** The same page with no words between a quarter and four fifths of its lines. */
const GAPPED = LINES.map((line, i) => (i < 10 || i > 32 ? line : [{ x: 170, text: " " }]));

/** A text PDF, one page unless told otherwise, with wide margins, open in page view. */
export async function openPages(
	page: Page,
	{
		hasGap = false,
		pageCount = 1,
		...options
	}: { cropMargins: boolean; hasGap?: boolean; pageCount?: number },
) {
	await resetStorage(page);
	await page.goto("/tabs/library");
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	await (await chooser).setFiles({
		name: "margins.pdf",
		mimeType: "application/pdf",
		buffer: Buffer.from(
			buildPdf({ title: TITLE, pages: Array(pageCount).fill([hasGap ? GAPPED : LINES]) }),
		),
	});
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 20_000 });
	await expect(page.locator(`[data-book-title="${TITLE}"]`)).toHaveCount(1, { timeout: 20_000 });
	await openBookFromLibrary(page, TITLE);
	const bookId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
	await page.evaluate(
		async ([id, pageOptions]) => {
			localStorage.setItem(`lesefluss:page-layout:${id}`, "single");
			localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view: "pages" }));
			localStorage.setItem("lesefluss:draw-hint-seen", "1");
			await window.__lesefluss_e2e_db?.execute(
				`UPDATE books SET page_options = '${pageOptions}' WHERE id = '${id}'`,
			);
		},
		[bookId, JSON.stringify({ direction: "ltr", coverAlone: true, ...options })],
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(page.getByTestId("page-view-page")).toBeVisible({ timeout: 20_000 });
	await expect(page.locator("[data-crop-clip]")).toHaveCount(options.cropMargins ? 1 : 0);
	return bookId;
}

export const editor = (page: Page) => page.getByTestId("note-editor");

export async function shownPage(page: Page) {
	const box = await page.getByTestId("page-view-page").boundingBox();
	if (!box) throw new Error("no page shown");
	return box;
}

export type Mark = {
	kind: string;
	text: string | null;
	color: string;
	width: string;
	page: number;
	geom: string;
};
export const marksOf = (page: Page, bookId: string) =>
	page.evaluate(
		(id) =>
			window.__lesefluss_e2e_db?.query(
				`SELECT kind, text, color, width, page, geom FROM page_marks WHERE book_id = '${id}' AND deleted = 0`,
			),
		bookId,
	) as Promise<Mark[]>;
