import { changelog } from "@lesefluss/core";
import { expect, type Page, test } from "@playwright/test";
import { whatsNewLayout } from "../src/components/whats-new-layout";
import { openBookFromLibrary, seedStrayAnchorBook } from "./helpers/seed";

const LAST_SEEN = "2026-11-01";
// Derived from the real changelog, so each release's entries need no edit here.
const { tiles } = whatsNewLayout(
	changelog.filter((e) => e.date > LAST_SEEN && e.tags.some((t) => t === "App" || t === "ESP32")),
);
const linkedTile = tiles.find((e) => e.link?.startsWith("/"));
const ambienceTile = tiles.find((e) => e.link === "ambient-sound");

/** Marks the changelog unseen, as an update does, and reloads so the popup opens on its own. */
async function openAfterUpdate(page: Page) {
	await page.evaluate((lastSeen) => {
		const db = window.__lesefluss_e2e_db;
		if (!db) throw new Error("No __lesefluss_e2e_db hook");
		return db.execute(
			`UPDATE settings SET last_seen_changelog_date = '${lastSeen}', onboarding_completed = 1`,
		);
	}, LAST_SEEN);
	await page.reload();
	await expect(page.getByTestId("whats-new-tile")).toHaveCount(tiles.length);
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
		const alsoNew = page.getByRole("button", { name: /^Also new/ });
		await expect(alsoNew).toBeInViewport({ ratio: 1 });

		await alsoNew.click();
		const header = page
			.getByTestId("whats-new-also-new")
			.getByText(/header and ⋯ menu.*Stop button.*voice sheet/);
		await header.scrollIntoViewIfNeeded();
		await expect(header).toBeInViewport({ ratio: 1 });
		expect(
			await page.getByTestId("whats-new-scroll").evaluate((el) => el.scrollWidth - el.clientWidth),
			"nothing runs off sideways",
		).toBeLessThanOrEqual(0);
	});
}

test("Show me over the open book closes the popup and opens that page", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);

	await openAfterUpdate(page);
	if (!linkedTile?.link) throw new Error("The newest release has no tile with Show me");
	await page.getByRole("button", { name: `Show me: ${linkedTile.title}` }).click();
	await expect(page.getByTestId("whats-new")).toBeHidden();
	await expect(page).toHaveURL(new RegExp(`${linkedTile.link}$`));
});

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
]) {
	test(`Show me on ambient sound opens the mixer over the open book at ${viewport.width}, else its settings page`, async ({
		page,
	}) => {
		await page.setViewportSize(viewport);
		const title = await seedStrayAnchorBook(page);
		if (!ambienceTile) throw new Error("The newest release has no ambient sound tile");
		const showMe = page.getByRole("button", { name: `Show me: ${ambienceTile.title}` });

		await openAfterUpdate(page);
		await showMe.click();
		await expect(page).toHaveURL(/\/tabs\/settings\/ambient-sound$/);

		await page.goto("/tabs/library");
		await openBookFromLibrary(page, title);
		await openAfterUpdate(page);
		await showMe.click();
		await expect(page.getByTestId("whats-new")).toBeHidden();
		await expect(page.getByRole("dialog").locator("[data-mixer]")).toBeVisible();
		await expect(page).toHaveURL(/\/tabs\/reader\//);
	});
}
