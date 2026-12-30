import type { EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, bigBookFixture } from "./helpers/big-book";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const TITLE = "Goal Book";

/** About 1,300 words: a one-month goal asks for roughly a paragraph and a half a day. */
function goalFixture(): EpubFixture {
	const paragraphs = Array.from(
		{ length: 50 },
		(_, i) =>
			`<p>Goal paragraph ${i + 1} holds a steady run of filler words so that one day's share of the book ends somewhere in the middle of the opening pages.</p>`,
	);
	return {
		title: TITLE,
		chapters: [{ id: "c1", href: "c1.htm", body: `<h1>ONE</h1>${paragraphs.join("")}` }],
		navPoints: [{ label: "1: One", href: "c1.htm" }],
	};
}

async function openBookPage(page: Page): Promise<void> {
	await page.getByRole("button", { name: "More actions" }).click();
	await page.getByRole("menuitem", { name: "Book details", exact: true }).click();
	await page.waitForURL(/\/tabs\/library\/book\//);
}

test("a goal set on the book page shows in the reader and is met by reading", async ({ page }) => {
	// Noon today: the 70 s fast-forward below must not cross midnight, where today's target
	// starts over from the position the reader moved back to.
	const noon = new Date();
	noon.setHours(12, 0, 0, 0);
	await page.clock.install({ time: noon });
	await seedFixture(page, goalFixture(), "goal.epub");
	await openBookFromLibrary(page, TITLE);
	await reader.expectLoaded(page);
	await expect(page.getByTestId("goal-chip")).toHaveCount(0);

	await openBookPage(page);
	await page.getByTestId("goal-entry").getByRole("button", { name: "Set goal" }).click();
	const sheet = page.getByRole("dialog");
	await sheet.getByRole("button", { name: "1 month" }).click();
	await expect(sheet.getByTestId("goal-missed-day")).toContainText("the daily target goes up");
	// Local notifications need the native shell; the web build has no reminder row.
	await expect(sheet.getByText("Reminder")).toHaveCount(0);
	await sheet.getByRole("button", { name: "Start goal" }).click();
	await expect(sheet).toHaveCount(0);

	const card = page.getByTestId("goal-card");
	await expect(card).toBeVisible();
	await expect(card).toContainText(/today/i);
	await expect(card).toContainText("vs plan");
	await expect(card).toContainText("Missed day: raise daily target");

	await page.getByRole("button", { name: /^(Start reading|Continue|Open reader)/ }).click();
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	const chip = page.getByTestId("goal-chip");
	// The chip sits in the expanded progress bar, which a scroll collapses again.
	await reader.showProgressBar(page);
	await expect(chip).toBeVisible();
	await expect(chip).toHaveAttribute("data-met", "false");
	await expect(page.getByTestId("goal-divider")).toHaveAttribute("data-passed", "false");

	// At reading pace: the session tracker only credits what it sees travelled slowly
	// enough between its polls, and only credited reading meets the target for good.
	for (let i = 0; i < 2; i++) {
		const saved = reader.waitForNextSave(page);
		await reader.wheel(page, 200);
		await saved;
		await reader.waitForTrackerTick(page);
	}

	await reader.showProgressBar(page);
	await expect(chip).toHaveAttribute("data-met", "true", { timeout: 10_000 });
	const back = reader.waitForNextSave(page);
	await reader.wheel(page, -3_000);
	await back;
	// Back at the start of the book, short of today's target of a paragraph and a half.
	expect(await reader.lastSavedWord(page)).toBeLessThan(10);
	// Met stays met for the day once reached, wherever the position goes after.
	await reader.showProgressBar(page);
	await expect(chip).toHaveAttribute("data-met", "true");
	await expect(page.getByTestId("goal-divider")).toHaveAttribute("data-passed", "true");
	await chip.click();
	await expect(page.getByText("to go")).toBeVisible();
	await expect(page.getByText("0 min")).toBeVisible();
	await page.keyboard.press("Escape");
	// A sitting under MIN_DURATION_MS is not kept; steps stay under the poll throttle guard.
	for (let i = 0; i < 7; i++) await page.clock.fastForward(10_000);

	// Leaving the reader ends the sitting; the saved row, not the reader's memory, keeps today met.
	await openBookPage(page);
	await expect(page.getByTestId("goal-card")).toHaveAttribute("data-met", "true");
	await page.reload();
	await expect(page.getByTestId("goal-card")).toHaveAttribute("data-met", "true");
});

/**
 * The shown chunk's pages with and without the divider, and where the target paragraph's
 * last line ends above the page's bottom edge. A divider cut off by the page is not drawn at all.
 */
async function dividerLayout(page: Page) {
	return page.evaluate(() => {
		const divider = document.querySelector<HTMLElement>("[data-testid=goal-divider]");
		const clip = document.querySelector<HTMLElement>(".lf-pages-clip");
		const chunk = clip?.querySelector<HTMLElement>(".lf-chunk:not([hidden])");
		const block = [...(chunk?.querySelectorAll("p") ?? [])].at(-1);
		const last = block ? [...block.getClientRects()].at(-1) : null;
		if (!clip || !chunk || !last) throw new Error("no target paragraph on a shown page");
		const page = clip.getBoundingClientRect();
		const width = chunk.scrollWidth;
		const layer = divider?.parentElement;
		if (layer) layer.style.display = "none";
		const widthWithout = chunk.scrollWidth;
		if (layer) layer.style.display = "";
		const box = divider?.getBoundingClientRect();
		return {
			drawn: !!divider?.checkVisibility(),
			onPage: !!box && box.top >= page.top && box.bottom <= page.bottom,
			width,
			widthWithout,
			gapBelow: page.bottom - last.bottom,
			dividerHeight: box?.height ?? 0,
		};
	});
}

async function toLastPage(page: Page) {
	await reader.showProgressBar(page);
	await reader.progressBar(page).getByRole("slider", { name: "Reading progress" }).press("End");
	if (await reader.browseBar(page).isVisible()) await reader.readFromHere(page);
	await expect(page.getByTestId("goal-divider")).toBeAttached();
}

test("in page mode the divider never adds a page, even when its paragraph ends a page", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await seedFixture(page, bigBookFixture(), "big.epub");
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await openBookPage(page);

	// Due today: the target is the end of the book, the last paragraph of the last chunk.
	await page.getByRole("button", { name: "Set goal" }).click();
	const sheet = page.getByRole("dialog");
	await sheet.getByRole("button", { name: "Custom date" }).click();
	await sheet
		.locator('input[type="date"]')
		.fill(await page.evaluate(() => new Date().toLocaleDateString("sv-SE")));
	await sheet.getByRole("button", { name: "Start goal" }).click();
	await page.getByRole("button", { name: /^(Start reading|Continue|Open reader)/ }).click();
	await reader.expectLoaded(page);
	await reader.setPaginationStyle(page, "page");
	await reader.blurFocusedControl(page);
	await toLastPage(page);

	const ordinary = await dividerLayout(page);
	expect(ordinary.drawn && ordinary.onPage).toBe(true);
	expect(ordinary.width).toBe(ordinary.widthWithout);

	// Shrink the page until the paragraph ends within a divider's height of its bottom.
	const dividerHeight = ordinary.dividerHeight;
	let height = page.viewportSize()?.height ?? 720;
	let layout = ordinary;
	for (let i = 0; i < 40 && !(layout.gapBelow >= 0 && layout.gapBelow < dividerHeight); i++) {
		height -= layout.gapBelow > 200 ? 37 : Math.max(1, Math.round(layout.gapBelow / 2));
		await page.setViewportSize({ width: 390, height });
		// The clip shrinks with the window at once, the pages only on the next frame's relayout:
		// measuring in between reads the old layout, and the loop stops on a gap that is gone.
		await expect
			.poll(() =>
				page.evaluate((viewport) => {
					const clip = document.querySelector<HTMLElement>(".lf-pages-clip");
					const chunk = clip?.querySelector<HTMLElement>(".lf-chunk:not([hidden])");
					if (!clip || !chunk || clip.getBoundingClientRect().bottom > viewport) return false;
					return chunk.style.height === `${clip.clientHeight}px`;
				}, height),
			)
			.toBe(true);
		layout = await dividerLayout(page);
	}
	expect(layout.gapBelow).toBeLessThan(dividerHeight);
	await expect(page.getByTestId("goal-divider")).toBeHidden();
	expect(layout.width).toBe(layout.widthWithout);
});
