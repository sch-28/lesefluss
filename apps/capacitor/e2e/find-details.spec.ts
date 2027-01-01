import { PORTRAIT_PNG_BASE64 } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, seedBigBook } from "./helpers/big-book";
import { openBookFromLibrary } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/** Find details on the edit page: Open Library's answers go into the form, and Save keeps them (LESE-133). */

const CORS = { "access-control-allow-origin": "*" };

async function openLibrary(page: Page) {
	const asked: string[] = [];
	await page.route(/^https:\/\/(covers\.)?openlibrary\.org\//, async (route) => {
		const url = new URL(route.request().url());
		asked.push(url.pathname);
		if (url.pathname === "/search.json")
			return route.fulfill({
				headers: CORS,
				json: {
					docs: [
						{
							key: "/works/OL1W",
							title: "The Big Book",
							author_name: ["Ada Writer"],
							first_publish_year: 1999,
							cover_i: 7,
						},
					],
				},
			});
		if (url.pathname === "/works/OL1W.json")
			return route.fulfill({ headers: CORS, json: { description: "A **long** tale." } });
		return route.fulfill({
			headers: CORS,
			contentType: "image/png",
			body: Buffer.from(PORTRAIT_PNG_BASE64, "base64"),
		});
	});
	return asked;
}

async function editBook(page: Page) {
	await seedBigBook(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	const id = new URL(page.url()).pathname.split("/").pop();
	await page.goto(`/tabs/library/book/${id}/edit`);
	await expect(page.getByLabel("Title", { exact: true })).toHaveValue(BIG_BOOK_TITLE);
}

test("found details go into the form, and only Save keeps them", async ({ page }) => {
	const asked = await openLibrary(page);
	await editBook(page);
	const dialog = page.getByRole("dialog", { name: "Find details" });
	expect(asked).toEqual([]);

	await page.getByRole("button", { name: "Find details" }).click();
	await expect(dialog.getByRole("button", { name: /The Big Book/ })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByLabel("Title", { exact: true }),
		"Escape closes the dialog only",
	).toBeVisible();

	await page.getByRole("button", { name: "Find details" }).click();
	await dialog.getByRole("button", { name: /The Big Book/ }).click();
	await expect(dialog.getByLabel("Use this title"), "the book has a title").not.toBeChecked();
	await expect(dialog.getByLabel("Use this description")).toBeChecked();
	await dialog.getByLabel("Use this title").check();
	await dialog.getByLabel("Use this cover").check();
	await dialog.getByRole("button", { name: "Use selected" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByLabel("Title", { exact: true })).toHaveValue("The Big Book");
	await expect(page.getByLabel("Description")).toHaveValue("A long tale.");
	await expect(page.getByRole("button", { name: "Change cover" })).toBeVisible();

	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page).not.toHaveURL(/\/edit$/);
	await page.goto("/tabs/library");
	await openBookFromLibrary(page, "The Big Book");
	await reader.expectLoaded(page);
	await page.goto(`/tabs/library/book/${new URL(page.url()).pathname.split("/").pop()}/edit`);
	await expect(page.getByLabel("Description")).toHaveValue("A long tale.");
	await expect(page.getByRole("button", { name: "Remove cover" })).toBeVisible();
});

test("a phone shows the matches and the comparison without cutting anything off", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 640 });
	await editBook(page);
	await openLibrary(page);
	const dialog = page.getByRole("dialog", { name: "Find details" });
	await page.getByRole("button", { name: "Find details" }).click();
	await dialog.getByRole("button", { name: /The Big Book/ }).click();
	// A row squeezed by the box's height would draw over the next one.
	await expect(dialog.getByText("A long tale.")).toBeVisible();
	const rows = await dialog
		.locator("label:has(input[type=checkbox])")
		.evaluateAll((all) => all.map((row) => row.scrollHeight <= row.clientHeight + 1));
	expect(rows).toEqual([true, true, true, true]);
	const apply = dialog.getByRole("button", { name: "Use selected" });
	await apply.scrollIntoViewIfNeeded();
	await expect(apply).toBeInViewport({ ratio: 1 });
	expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
