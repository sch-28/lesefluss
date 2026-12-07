import { expect, type Page, test } from "@playwright/test";
import { BROWSE_STRIP_PX } from "../src/reader/shell/browse-strip-inset";
import {
	CHAPTER_NOVEL_TITLE,
	chapterHeading,
	openingPhrase,
	seedChapterNovel,
} from "./helpers/chapter-novel";
import { openBookFromLibrary } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * A chapter jump lands on the chapter's first word, its heading's: from book
 * detail's chapter list (with no reader mounted, so the reopen proves it was
 * saved), from Contents in scroll mode and in page mode, where the pick is saved too. Not on the previous
 * chapter's last word, where a start on the heading's `# ` marker used to map.
 * Right-click stands in for the card's long press.
 */

const CHAPTER = 3;

/** Chapter `n`'s own heading, not a title the reader injects (those are non-content). */
const headingOf = (page: Page, n: number) =>
	reader.text(page).locator("h2:not([data-nc])", { hasText: chapterHeading(n) });

/** The first word of chapter `n`'s heading. */
const headingWord = (page: Page, n: number): Promise<number> =>
	reader.firstWordPositionIn(headingOf(page, n));

/**
 * Checks the scroll reader has chapter `n`'s heading on its top edge, or `insetPx` below
 * it, and returns the heading's first word.
 */
async function expectHeadingOnTop(page: Page, n: number, insetPx = 0): Promise<number> {
	const word = await headingWord(page, n);
	await expect.poll(() => reader.wordLineOffsetFromTop(page, word)).toBeLessThan(insetPx + 6);
	expect(await reader.wordLineOffsetFromTop(page, word)).toBeGreaterThanOrEqual(insetPx - 2);
	const previousEnd = `ending${n - 1}x40`;
	if (insetPx === 0) {
		expect(await reader.isLabelInView(page, previousEnd), "the previous chapter's last line").toBe(
			false,
		);
		return word;
	}
	const last = await page.evaluate(
		(label) => window.__e2eWords?.find(label)?.word ?? null,
		previousEnd,
	);
	const box = last === null ? null : await reader.boxOfWord(page, last);
	if (last !== null && box)
		expect(
			(await reader.wordLineOffsetFromTop(page, last)) + box.height,
			"the previous chapter's last line lies under the browse strip, if at all",
		).toBeLessThanOrEqual(insetPx);
	return word;
}

test("a chapter jump from book detail opens on the heading's first word, a reopen keeps it, and a TOC jump lands on the next heading", async ({
	page,
}) => {
	await seedChapterNovel(page);
	await page
		.locator(`[data-book-title="${CHAPTER_NOVEL_TITLE}"]`)
		.first()
		.click({ button: "right" });
	await page.getByRole("menuitem", { name: "Details" }).click();
	await page.waitForURL(/\/tabs\/library\/book\//);
	// Scoped by heading: the "About this file" card also carries a Chapters row.
	const chapters = page
		.locator("section")
		.filter({ has: page.getByRole("heading", { name: /^Chapters/ }) });
	await chapters.getByRole("button", { name: new RegExp(`Chapter ${CHAPTER}$`) }).click();

	await page.waitForURL(/\/tabs\/reader\//);
	await reader.expectLoaded(page);
	await reader.waitRevealed(page);
	const id = reader.bookIdFromUrl(page);
	const word = await expectHeadingOnTop(page, CHAPTER);
	expect((await reader.savedRow(page, id))?.wordPosition).toBe(word);

	await page.goto("/tabs/library");
	await openBookFromLibrary(page, CHAPTER_NOVEL_TITLE);
	await reader.waitRevealed(page);
	expect(await expectHeadingOnTop(page, CHAPTER)).toBe(word);

	await reader.waitOpenSettled(page);
	const committed = await reader.moveToChapter(page, `Chapter ${CHAPTER + 1}`);
	await reader.waitPastJumpGuard(page);
	// A Contents pick browses, and a jump while browsing lands below the browse strip (LESE-278).
	const next = await expectHeadingOnTop(page, CHAPTER + 1, BROWSE_STRIP_PX);
	const openingWord = await reader.firstWordPositionIn(
		reader.text(page).locator("p", { hasText: openingPhrase(CHAPTER + 1) }),
	);
	// "Chapter Heading N" is three words, right before the opening paragraph.
	expect(next).toBe(openingWord - 3);
	expect(committed).toBe(next);
	expect(await reader.lastSavedWord(page)).toBe(next);
});

test("in page mode, a TOC jump to a heading on a later page than the previous chapter's last word lands on the heading's page, and a reopen returns there", async ({
	page,
}) => {
	await page.setViewportSize({ width: 420, height: 900 });
	await seedChapterNovel(page, { endFigure: true });
	await openBookFromLibrary(page, CHAPTER_NOVEL_TITLE);
	await reader.waitOpenSettled(page);
	await reader.setPaginationStyle(page, "page");
	const heading = headingOf(page, CHAPTER);
	// Chapter 2 ends in a tall figure, which takes its last text's page away from the heading.
	const previousLastWordShown = () => reader.isLabelInView(page, `ending${CHAPTER - 1}x40.`);

	const committed = await reader.moveToChapter(page, `Chapter ${CHAPTER}`);
	await expect(heading).toBeInViewport();
	expect(await previousLastWordShown()).toBe(false);
	const word = await headingWord(page, CHAPTER);
	expect(committed).toBe(word);
	expect(await reader.pageModeVisibleWords(page)).toContain(word);

	await reader.leaveFlushed(page);
	await openBookFromLibrary(page, CHAPTER_NOVEL_TITLE);
	await expect(heading).toBeInViewport({ timeout: 10_000 });
	expect(await previousLastWordShown()).toBe(false);
});

test("a scroll that comes to rest with a heading on the top edge saves the heading's first word", async ({
	page,
}) => {
	await seedChapterNovel(page);
	await openBookFromLibrary(page, CHAPTER_NOVEL_TITLE);
	await reader.waitOpenSettled(page);
	await reader.moveToChapter(page, `Chapter ${CHAPTER}`);
	await reader.waitPastJumpGuard(page);
	const heading = headingOf(page, CHAPTER);
	let saves = await reader.saveCount(page);
	await reader.wheel(page, -400);
	await reader.waitForSaveAbove(page, saves, 5000);
	saves = await reader.saveCount(page);

	await reader.wheelTargetTo(page, heading, "top");

	await reader.waitForSaveAbove(page, saves, 5000);
	expect(await reader.lastSavedWord(page)).toBe(await headingWord(page, CHAPTER));
});
