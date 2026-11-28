import { expect, test } from "@playwright/test";
import { openBookFromLibrary, seedStrayAnchorBook } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * Regression for the jump → scroll-settle race: a settle after a Contents jump
 * once overwrote the committed position with the viewport-top word, still inside
 * the previous chapter on tall scroll viewports. Read from here commits the
 * chapter, so that save is the one that must survive.
 */
test("scroll-settle after a TOC jump must not rewind the committed word position", async ({
	page,
}) => {
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);

	await reader.moveToChapter(page, "2: Second");
	await expect(reader.heading(page, "TITLE 2")).toBeInViewport({ timeout: 5000 });
	await reader.waitPastJumpGuard(page);

	// Chapter 2 opens with its number, a heading of its own above "TITLE 2"; a
	// stomping settle lands further back, inside chapter 1.
	const number = reader.heading(page, /^2$/);
	expect(await reader.lastSavedWord(page)).toBe(await reader.firstWordPositionIn(number));
});
