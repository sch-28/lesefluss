import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, seedStrayAnchorBook } from "./helpers/seed";

/** Marks the changelog unseen, as an update does, and reloads so the popup opens on its own. */
async function openAfterUpdate(page: Page) {
	await page.evaluate(() => {
		const db = window.__lesefluss_e2e_db;
		if (!db) throw new Error("No __lesefluss_e2e_db hook");
		return db.execute(
			"UPDATE settings SET last_seen_changelog_date = '2026-11-01', onboarding_completed = 1",
		);
	});
	await page.reload();
	await expect(page.getByTestId("whats-new-tile")).toHaveCount(3);
}

const scrollOverflow = (page: Page) =>
	page.getByTestId("whats-new-scroll").evaluate((el) => el.scrollHeight - el.clientHeight);

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
]) {
	test(`the tiles and Also new fit without scrolling at ${viewport.width}x${viewport.height}`, async ({
		page,
	}) => {
		await page.setViewportSize(viewport);
		await seedStrayAnchorBook(page);
		await openAfterUpdate(page);
		// A 3-button Android navigation bar, the tallest bottom inset.
		await page.evaluate(() =>
			document.documentElement.style.setProperty("--safe-area-inset-bottom", "48px"),
		);
		await expect.poll(() => scrollOverflow(page)).toBeLessThanOrEqual(0);
		await expect(page.getByRole("button", { name: /^Also new/ })).toBeInViewport({ ratio: 1 });
	});
}

test("Show me over the open book closes the popup and opens that page", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);

	await openAfterUpdate(page);
	await page.getByRole("button", { name: "Show me: Read from your own storage" }).click();
	await expect(page.getByTestId("whats-new")).toBeHidden();
	await expect(page).toHaveURL(/\/tabs\/settings\/storage$/);
});
