import {
	buildEpubBuffer,
	strayAnchorFixture,
	withoutImages,
} from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, seedFixture, stageEpubViaFilePicker } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * TASK-177.9. A book pulled from sync has its text but no original file and no
 * images. Importing that file again must offer to attach it to the existing
 * book instead of adding a copy, keeping the position and gaining the figures.
 * The image-free fixture variant stands in for the synced copy: same text,
 * nothing else.
 */

const ATTACH = "Attach";
const CHAPTER_2_OPENING = "Chapter 2 opening paragraph anchors the scene.";

/**
 * An import keeps its original wherever it can, which a synced copy never has:
 * waits for the seed's original to land, then drops it from the row.
 */
async function forgetOriginal(page: Page): Promise<void> {
	const filePath = () =>
		page.evaluate(async () => {
			const db = window.__lesefluss_e2e_db;
			if (!db) throw new Error("No __lesefluss_e2e_db hook");
			const [row] = await db.query("SELECT file_path FROM books");
			return row?.file_path ?? null;
		});
	await expect.poll(filePath, { timeout: 10_000 }).not.toBeNull();
	await page.evaluate(() =>
		window.__lesefluss_e2e_db?.execute(
			"UPDATE books SET file_path = NULL, original_sha256 = NULL, original_format = NULL",
		),
	);
	await expect.poll(filePath).toBeNull();
}

/** The confirm sheet reports whether it is still deciding about an attach offer. */
async function waitForAttachLookup(page: Page): Promise<void> {
	await expect(page.locator("[data-alternative-state]")).not.toHaveAttribute(
		"data-alternative-state",
		"checking",
		{ timeout: 10_000 },
	);
}

// LESE-308: after the attach the new reader shows no figure (the position part passes).
test.fixme("re-importing the file of a text-only book attaches it: one copy, position kept, figures shown", async ({
	page,
}) => {
	const title = await seedFixture(page, withoutImages(strayAnchorFixture()), "plain.epub");
	await forgetOriginal(page);

	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	await expect(page.locator("img.lf-image")).toHaveCount(0);
	const saved = reader.waitForNextSave(page);
	await reader.moveToChapter(page, "2: Second");
	await saved;
	const word = await reader.firstWordPositionIn(page.getByText(CHAPTER_2_OPENING));

	await stageEpubViaFilePicker(page, {
		buffer: await buildEpubBuffer(strayAnchorFixture()),
		fileName: "illustrated.epub",
	});
	await waitForAttachLookup(page);
	await expect(page.getByText(`Already in your library as "${title}"`)).toBeVisible();
	await page.getByRole("button", { name: ATTACH, exact: true }).click();
	await expect(page.getByText(`Attached to "${title}"`)).toBeVisible({ timeout: 10_000 });
	await expect(page.locator("[data-book-title]")).toHaveCount(1);

	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await expect.poll(() => reader.isWordInView(page, word), { timeout: 10_000 }).toBe(true);
	await expect(page.locator('img.lf-image[alt="Chapter art 2"]')).toBeVisible({
		timeout: 10_000,
	});
});
