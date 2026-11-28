import { expect, test } from "@playwright/test";
import { openBookFromLibrary, seedStrayAnchorBook } from "./helpers/seed";
import { reader } from "./page-objects/reader";

test("search result click jumps the reader to the matching word", async ({ page }) => {
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);

	// Open search modal via header button.
	await reader.openSearch(page);
	const input = page.getByPlaceholder("Search in book…");
	await expect(input).toBeVisible();

	// Phrase unique to chapter 2 in the fixture.
	const phrase = "Chapter 2 sixth";
	await input.fill(phrase);

	// Click first result. The search modal renders results as <ul><li><button>
	// snippets containing the matched phrase; the button bubbles to handleResultTap.
	const firstResult = page.locator("ul li button", { hasText: phrase }).first();
	await firstResult.click();
	await expect(reader.browseBar(page)).toBeVisible();

	// Reader navigated to the hit; the matching paragraph should be in viewport.
	// Scope to the reader paragraph (the search result button also contains the
	// matched text snippet, triggering strict-mode collisions otherwise).
	await expect(
		reader.text(page).locator("p", {
			hasText: "Chapter 2 sixth paragraph closes the chapter completely.",
		}),
	).toBeInViewport({ timeout: 5000 });
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

	test("a search jump closes the highlight popover a tap opened at the old spot", async ({
		page,
	}) => {
		const title = await seedStrayAnchorBook(page);
		await openBookFromLibrary(page, title);
		await reader.selectWords(page, "opening", "paragraph");
		const highlighted = await reader.applyHighlight(page, "yellow");
		await reader.dismissSelection(page);
		const box = await reader.boxOfWord(page, highlighted);
		if (!box) throw new Error("the highlighted word is not drawn");
		// One tap on a highlight opens its actions on the new reader.
		await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
		await expect(reader.selectionToolbar(page)).toBeVisible();

		await page.getByRole("button", { name: "More actions" }).click();
		await page.getByRole("button", { name: "Search in book" }).click();
		const phrase = "Chapter 2 sixth";
		await page.getByPlaceholder("Search in book…").fill(phrase);
		await page.locator("ul li button", { hasText: phrase }).first().click();

		await expect(
			reader.text(page).locator("p", {
				hasText: "Chapter 2 sixth paragraph closes the chapter completely.",
			}),
		).toBeInViewport({ timeout: 5000 });
		await expect(page.getByPlaceholder("Search in book…")).toBeHidden();
		// The toolbar hides while the search sheet is open and comes back on close
		// unless the jump ended the selection, so its absence needs a settled frame.
		await page.waitForTimeout(500);
		// The search hit bar is a toolbar of its own on the new reader.
		await expect(page.locator(".selection-toolbar")).toHaveCount(0);
	});
});
