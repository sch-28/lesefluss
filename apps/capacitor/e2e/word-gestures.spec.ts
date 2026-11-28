import { expect, type Page, test } from "@playwright/test";
import { isOwnA11yNode } from "./helpers/a11y-audit";
import { bigBookFixture } from "./helpers/big-book";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * Word taps and long presses after they moved to document-level handling
 * (word-gestures.ts): sighted taps and presses behave as before by touch
 * (whose click comes in a later task), and book text reaches
 * screen readers as paragraphs, not one node per word.
 */

test.use({ viewport: { width: 420, height: 800 } });

async function openBook(page: Page) {
	const title = await seedFixture(page, bigBookFixture({ paragraphCount: 120 }), "big.epub");
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	await reader.waitPastJumpGuard(page);
}

/** A word on screen, a few lines down. */
const wordOf = async (page: Page) => (await reader.scrollModeTopWord(page)) + 40;

async function centreOfWord(page: Page, word: number) {
	const box = await reader.boxOfWord(page, word);
	if (!box) throw new Error(`word ${word} is not drawn`);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("a long press on a word still starts a selection", async ({ page }) => {
	await openBook(page);
	const word = await wordOf(page);
	const point = await centreOfWord(page, word);
	await reader.touchLongPressBetween(page, point, point);
	await expect(reader.selectionToolbar(page)).toBeVisible();
	expect(await reader.decoratedWords(page, "selection")).toContain(word);
});

test("book text reaches screen readers as paragraphs, not one node per word", async ({ page }) => {
	await openBook(page);
	const paragraph = "[data-testid=labs-reader-text] .lf-section p";
	await expect(reader.text(page).locator(".lf-section p span"), "no element per word").toHaveCount(
		0,
	);
	expect(await isOwnA11yNode(page, paragraph), "the paragraph is a node").toBe(true);
});

test.describe("by touch", () => {
	test.use({ hasTouch: true });

	test("a tap makes the word the reading position, a second tap looks it up", async ({ page }) => {
		await openBook(page);
		const word = await wordOf(page);
		const point = await centreOfWord(page, word);
		const saves = await reader.saveCount(page);
		await page.touchscreen.tap(point.x, point.y);
		await expect.poll(() => reader.decoratedWords(page, "active")).toEqual([word]);
		await reader.waitForSaveAbove(page, saves, 5000);
		expect(await reader.lastSavedWord(page)).toBe(word);

		await page.touchscreen.tap(point.x, point.y);
		await expect(page.getByRole("dialog")).toBeVisible();
	});

	test("a tap in the gap between two words takes the nearer one", async ({ page }) => {
		await openBook(page);
		const from = await wordOf(page);
		const gap = await page.evaluate((from) => {
			const words = window.__e2eWords;
			for (let i = from; words && i < from + 200; i++) {
				const a = words.box(i);
				const b = words.box(i + 1);
				if (!a || !b || Math.abs(a.y - b.y) > 1 || b.x - (a.x + a.width) < 3) continue;
				return { x: (a.x + a.width + b.x) / 2, y: a.y + a.height / 2, words: [i, i + 1] };
			}
			return null;
		}, from);
		if (!gap) throw new Error("No gap between two words on one line");
		const saves = await reader.saveCount(page);
		await page.touchscreen.tap(gap.x, gap.y);
		await reader.waitForSaveAbove(page, saves, 5000);
		expect(gap.words).toContain(await reader.lastSavedWord(page));
	});

	test("page mode: a tap on a word in the middle shows the chrome and saves nothing", async ({
		page,
	}) => {
		await openBook(page);
		await reader.setPaginationStyle(page, "page");
		await reader.blurFocusedControl(page);
		await reader.waitPositionQuiet(page);
		const first = await reader.pageModeFirstVisibleWord(page);
		const box = await reader.text(page).boundingBox();
		if (!box) throw new Error("No page view");
		let middle: { x: number; y: number } | null = null;
		for (const word of await reader.pageModeVisibleWords(page)) {
			const point = await centreOfWord(page, word);
			if (point.x > box.x + box.width * 0.4 && point.x < box.x + box.width * 0.6) {
				middle = point;
				break;
			}
		}
		if (!middle) throw new Error("No word in the middle of the page");
		const tap = middle;
		await reader.expectNoSaveDuring(page, async () => {
			await page.touchscreen.tap(tap.x, tap.y);
			await expect(reader.progressBar(page)).toBeVisible();
		});
		expect(await reader.pageModeFirstVisibleWord(page)).toBe(first);
	});
});

test("page mode: focus on text pages ahead neither scrolls the page nor saves", async ({
	page,
}) => {
	await openBook(page);
	await reader.setPaginationStyle(page, "page");
	await reader.blurFocusedControl(page);
	await reader.waitPositionQuiet(page);
	const first = await reader.pageModeFirstVisibleWord(page);
	const visible = await reader.pageModeVisibleWords(page);
	// A paragraph a few pages on in the shown chunk, marked so the steps below find it again.
	const ahead = await page.evaluate(
		(last) => {
			const paragraphs = document.querySelectorAll<HTMLElement>(
				"[data-testid=labs-reader-text] .lf-chunk:not([hidden]) p",
			);
			const p = [...paragraphs].find((el) => (window.__e2eWords?.firstIn(el) ?? -1) > last + 400);
			p?.setAttribute("data-e2e-ahead", "");
			return p ? window.__e2eWords?.firstIn(p) : null;
		},
		Math.max(...visible),
	);
	expect(Number.isInteger(ahead)).toBe(true);
	// Every box around the paragraph: its scroll offsets and its transform.
	const boxes = () =>
		page.evaluate(() => {
			const out: string[] = [];
			for (let e = document.querySelector("[data-e2e-ahead]"); e; e = e.parentElement) {
				out.push(
					`${e.className} ${e.scrollLeft},${e.scrollTop} ${(e as HTMLElement).style.transform}`,
				);
			}
			const root = document.scrollingElement;
			out.push(`root ${root?.scrollLeft},${root?.scrollTop}`);
			return out;
		});
	const before = await boxes();

	await reader.expectNoSaveDuring(page, async () => {
		// What a screen reader's focus does: bring the focused text into view.
		await page.evaluate(() => document.querySelector("[data-e2e-ahead]")?.scrollIntoView());
	});

	expect(await boxes(), "no box around the page scrolled or moved").toEqual(before);
	expect(await reader.pageModeFirstVisibleWord(page)).toBe(first);
});

test("paused RSVP stays within the screen, its word and controls in view", async ({ page }) => {
	await openBook(page);
	await reader.toggleRsvp(page);
	await expect(page.locator(".rsvp-display--paused")).toBeVisible();
	const view = await page.getByTestId("labs-rsvp").boundingBox();
	if (!view) throw new Error("No reader view");
	expect(view.y + view.height, "the reader view ends within the screen").toBeLessThanOrEqual(800);
	await expect(page.locator(".rsvp-focal")).toBeInViewport();
	await expect(page.getByRole("button", { name: "Play" })).toBeInViewport();
});
