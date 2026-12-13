import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, seedBigBook } from "./helpers/big-book";
import { openBookFromLibrary } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const PHONE = { width: 420, height: 900 };

// The Aa menu offers the showing side's themes; a dark device seeds a fresh install dark.
test.use({ colorScheme: "dark" });

async function chooseHighContrast(page: Page) {
	await reader.openAppearance(page);
	await page.getByRole("button", { name: "High contrast", exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(page.locator(".appearance-popover-content")).toHaveCount(0);
	await expect(page.locator("html")).toHaveClass(/\bhigh-contrast\b/);
}

test("high contrast paints white on black with its yellow accent and highlight underlines", async ({
	page,
}) => {
	await page.setViewportSize(PHONE);
	await seedBigBook(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await chooseHighContrast(page);

	await expect(page.locator("html")).toHaveClass(/\bdark\b/);
	const painted = await page.evaluate(() => {
		const p = document.querySelector<HTMLElement>("[data-testid=reader-text] p");
		if (!p) throw new Error("reader not rendered");
		// The rule under test, read off the highlight's style: no word need be highlighted through the UI.
		const highlight = getComputedStyle(p, "::highlight(lf-highlight-yellow)");
		return {
			text: getComputedStyle(p).color,
			highlightUnderline: `${highlight.textDecorationLine} ${highlight.textDecorationStyle} ${highlight.textDecorationColor}`,
			body: getComputedStyle(document.body).backgroundColor,
			primary: getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
			readingText: getComputedStyle(document.documentElement)
				.getPropertyValue("--reading-text")
				.trim(),
		};
	});
	expect(painted).toEqual({
		text: "rgb(255, 255, 255)",
		highlightUnderline: "underline solid rgb(255, 235, 59)",
		body: "rgb(0, 0, 0)",
		primary: "#ffd60a",
		readingText: "#ffffff",
	});
});

test("a restart paints high contrast from the first frame", async ({ page }) => {
	await page.setViewportSize(PHONE);
	await seedBigBook(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await chooseHighContrast(page);

	// "interactive" comes after the inline head script and before any module
	// script runs, so only index.html's own first paint has set classes by then.
	await page.addInitScript(() => {
		document.addEventListener("readystatechange", () => {
			if (document.readyState !== "interactive") return;
			(window as { __firstPaintClasses?: string }).__firstPaintClasses =
				document.documentElement.className;
		});
	});
	await page.reload();
	const classes = await page.evaluate(
		() => (window as { __firstPaintClasses?: string }).__firstPaintClasses ?? "",
	);
	expect(classes).toMatch(/\bdark\b/);
	expect(classes).toMatch(/\bhigh-contrast\b/);
});
