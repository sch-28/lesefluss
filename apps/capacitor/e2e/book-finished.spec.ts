import type { EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/** LESE-327: a book is finished by reading its real end or by Mark as finished, never by its percent. */

const TITLE = "Finish Book";

function finishFixture(): EpubFixture {
	const paragraphs = Array.from(
		{ length: 60 },
		(_, i) =>
			`<p>Finish paragraph ${i + 1} carries a plain run of filler words so the book is long enough to sit well past ninety five percent without its end on screen.</p>`,
	);
	return {
		title: TITLE,
		chapters: [{ id: "c1", href: "c1.htm", body: `<h1>ONE</h1>${paragraphs.join("")}` }],
		navPoints: [{ label: "1: One", href: "c1.htm" }],
	};
}

async function sql(page: Page, query: string) {
	return page.evaluate((q) => window.__lesefluss_e2e_db?.query(q), query);
}

async function bookRow(page: Page) {
	const rows = await sql(page, "SELECT id, word_count, finished_at FROM books");
	const row = rows?.[0];
	if (!row) throw new Error("no book");
	return row as { id: string; word_count: number; finished_at: number | null };
}

/** Puts the saved place at `share` of the book after a real sitting, as reading there would. */
async function placeAt(page: Page, share: number) {
	const { id, word_count } = await bookRow(page);
	await page.evaluate(
		(q) => window.__lesefluss_e2e_db?.execute(q),
		`UPDATE books SET word_position = ${Math.floor(word_count * share)}, first_sitting_at = 1, last_read = 1, updated_at = updated_at + 1 WHERE id = '${id}'`,
	);
	return id;
}

async function openDetails(page: Page, id: string) {
	await page.goto(`/tabs/library/book/${id}`);
	await expect(page.getByRole("button", { name: "More actions" }).first()).toBeVisible();
}

async function menuItem(page: Page, name: string) {
	await page.getByRole("button", { name: "More actions" }).first().click();
	return page
		.getByRole("menuitem", { name, exact: true })
		.or(page.getByRole("button", { name, exact: true }));
}

for (const width of [390, 1280]) {
	test.describe(`at ${width}px`, () => {
		test.use({ viewport: { width, height: width < 600 ? 844 : 900 } });

		test("a book at 96 % is not finished; Mark as finished and back in Book details", async ({
			page,
		}) => {
			await seedFixture(page, finishFixture(), "finish.epub");
			const id = await placeAt(page, 0.96);
			await openDetails(page, id);
			expect((await bookRow(page)).finished_at).toBeNull();
			const mark = await menuItem(page, "Mark as finished");
			await expect(mark).toBeVisible();
			await page.waitForTimeout(400);
			await page.screenshot({ path: test.info().outputPath(`details-96-${width}.png`) });

			await mark.click();
			await expect.poll(async () => (await bookRow(page)).finished_at).not.toBeNull();
			const unmark = await menuItem(page, "Mark as not finished");
			await expect(unmark).toBeVisible();
			await page.waitForTimeout(400);
			await page.screenshot({ path: test.info().outputPath(`details-finished-${width}.png`) });

			await unmark.click();
			await expect.poll(async () => (await bookRow(page)).finished_at).toBeNull();
		});

		test("opening at the end offers Mark as finished and finishes nothing by itself", async ({
			page,
		}) => {
			await seedFixture(page, finishFixture(), "finish.epub");
			await placeAt(page, 0.999);
			await page.reload();
			await openBookFromLibrary(page, TITLE);
			await reader.expectLoaded(page);
			await reader.waitOpenSettled(page);
			const end = page.getByTestId("book-end-finish");
			await expect(page.getByText("Finish paragraph 60 ", { exact: false })).toBeInViewport();
			await expect(end.getByRole("button", { name: "Mark as finished" })).toBeVisible();
			expect((await bookRow(page)).finished_at).toBeNull();

			await end.getByRole("button", { name: "Mark as finished" }).click();
			await expect(end.getByRole("button", { name: "Mark as not finished" })).toBeInViewport();
			await expect.poll(async () => (await bookRow(page)).finished_at).not.toBeNull();
			await page.screenshot({ path: test.info().outputPath(`end-${width}.png`) });
		});
	});
}
