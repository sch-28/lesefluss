import {
	buildEpubBuffer,
	strayAnchorFixture,
} from "@lesefluss/book-import/test-fixtures/build-epub";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { smallComic } from "../e2e/helpers/page-book-fixtures";
import { authFile, type UserKey } from "./support/app";
import { addToLibrary } from "./support/library";

/**
 * LESE-268.5: an ordered collection shared as a list. Dee owns one of Cy's two
 * files: that place links to her own book, the other stays missing.
 */
const COMIC = smallComic();
const EPUB = strayAnchorFixture();
const EPUB_TITLE = EPUB.title ?? "Stray Anchor Test";
const LIST = "Shared run";

async function newPage(browser: Browser, user: UserKey, width: number) {
	const context = await browser.newContext({
		storageState: authFile(user),
		viewport: { width, height: width > 600 ? 800 : 844 },
	});
	return { context, page: await context.newPage() };
}

async function importFile(page: Page, title: string, file: Parameters<Page["setInputFiles"]>[1]) {
	await page.goto("/app/tabs/library");
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	await (await chooser).setFiles(file);
	await addToLibrary(page, title);
}

const shoot = (page: Page, name: string) =>
	page.screenshot({ path: test.info().outputPath(`${name}.png`) });

async function shareWithDee(page: Page, button: RegExp) {
	await page.getByRole("button", { name: "Share collection" }).click();
	const sheet = page.getByTestId("share-collection-sheet");
	await expect(sheet.getByTestId("share-collection-what")).toContainText(
		"No files and no pictures are sent, and no links to your cloud storage unless you include them below.",
	);
	await sheet.getByRole("radio", { name: /Dee/ }).check();
	return { sheet, send: sheet.getByRole("button", { name: button }) };
}

test("a shared ordered collection arrives as a list: own files linked, the rest missing", async ({
	browser,
}) => {
	test.setTimeout(240_000);
	const cy = await newPage(browser, "cy", 1280);
	const dee = await newPage(browser, "dee", 390);
	await importFile(cy.page, COMIC.title, COMIC.path);
	await importFile(cy.page, EPUB_TITLE, {
		name: "stray-anchors.epub",
		mimeType: "application/epub+zip",
		buffer: await buildEpubBuffer(EPUB),
	});
	await importFile(dee.page, COMIC.title, COMIC.path);

	await cy.page.goto("/app/tabs/library/collections/new");
	await cy.page.getByRole("textbox", { name: "Name" }).fill(LIST);
	await cy.page.getByRole("switch", { name: "Keep in order" }).click();
	await cy.page.getByRole("button", { name: new RegExp(COMIC.title) }).click();
	await cy.page.getByRole("button", { name: new RegExp(EPUB_TITLE) }).click();
	await cy.page.getByRole("button", { name: "Create with 2 books" }).click();
	await cy.page.waitForURL(/collection=|collections\/[0-9a-f]+/);
	const id =
		new URL(cy.page.url()).searchParams.get("collection") ??
		cy.page.url().match(/collections\/([0-9a-f]+)/)?.[1];
	await cy.page.goto(`/app/tabs/library/collections/${id}`);
	await expect(cy.page.getByTestId("collection-entries")).toBeVisible();

	for (const width of [1280, 390]) {
		await cy.page.setViewportSize({ width, height: width > 600 ? 800 : 844 });
		const { sheet } = await shareWithDee(cy.page, /^Share with Dee$/);
		await expect(sheet.getByTestId("share-collection-what")).toContainText("2 titles");
		await shoot(cy.page, `1-share-sheet-${width}`);
		const box = await sheet.boundingBox();
		expect(box && box.x >= 0 && box.x + box.width <= width + 1).toBe(true);
		await sheet.getByRole("button", { name: "Cancel" }).click();
		await expect(sheet).toBeHidden();
	}

	const first = await shareWithDee(cy.page, /^Share with Dee$/);
	// The first share of an account asks for the consent up front; later ones have it on record.
	const consent = first.sheet.getByTestId("share-collection-consent").getByRole("checkbox");
	if (await consent.isVisible()) {
		await expect(first.send).toBeDisabled();
		await expect(first.sheet.getByTestId("share-collection-missing")).toHaveText(
			"Confirm that you may share this list.",
		);
		await shoot(cy.page, "2-share-sheet-consent-390");
		await consent.check();
	}
	await first.send.click();
	await expect(first.sheet).toBeHidden();

	await dee.page.goto("/app/tabs/social/inbox");
	await expect(dee.page.getByText(LIST, { exact: true })).toBeVisible();
	await expect(dee.page.getByText(/^2 titles · no files/)).toBeVisible();
	await shoot(dee.page, "3-inbox-390");
	await dee.page.getByRole("button", { name: "Add to library" }).click();
	await dee.page.waitForURL(/\/collections\//);

	const places = dee.page.locator(
		'[data-testid="collection-book"], [data-testid="collection-missing"]',
	);
	await expect(places).toHaveCount(2);
	await expect(places.nth(0)).toHaveAttribute("data-testid", "collection-book");
	await expect(places.nth(0)).toContainText(COMIC.title);
	await expect(places.nth(1)).toHaveAttribute("data-testid", "collection-missing");
	await expect(places.nth(1)).toContainText(EPUB_TITLE);
	await expect(dee.page.getByText(/^Shared by Cy · /)).toBeVisible();
	await expect(dee.page.getByRole("button", { name: "Share collection" })).toHaveCount(0);
	await shoot(dee.page, "4-friends-copy-390");
	await dee.page.setViewportSize({ width: 1280, height: 800 });
	await shoot(dee.page, "4-friends-copy-1280");

	// At 390 px the label drops the name, so Cancel, Stop sharing and Send update fit one row.
	const again = await shareWithDee(cy.page, /^Send update( to Dee)?$/);
	const footerTops = await Promise.all(
		[
			again.sheet.getByRole("button", { name: "Cancel" }),
			again.sheet.getByRole("button", { name: "Stop sharing" }),
			again.send,
		].map(async (b) => (await b.boundingBox())?.y),
	);
	expect(new Set(footerTops).size).toBe(1);
	await again.send.click();
	await expect(again.sheet).toBeHidden();

	await dee.page.reload();
	const banner = dee.page.getByTestId("collection-share-update");
	await expect(banner).toBeVisible();
	await shoot(dee.page, "5-update-banner-1280");
	await dee.page.setViewportSize({ width: 390, height: 844 });
	await shoot(dee.page, "5-update-banner-390");
	await banner.getByRole("button", { name: "Apply update" }).click();
	await expect(banner).toBeHidden();
	await expect(places).toHaveCount(2);

	await cy.context.close();
	await dee.context.close();
});
