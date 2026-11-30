import { type Browser, expect, type Page, test } from "@playwright/test";
import { smallComic } from "../e2e/helpers/page-book-fixtures";
import { authFile, type UserKey } from "./support/app";

/**
 * LESE-268.11: Cy shares a one-book list asking Dee to read it together; Dee
 * says yes on her copy, both see the track, Cy starts #1 and Dee joins it.
 */
const COMIC = smallComic();
const LIST = "Read-along run";

async function newPage(browser: Browser, user: UserKey, width: number) {
	const context = await browser.newContext({
		storageState: authFile(user),
		viewport: { width, height: width > 600 ? 800 : 844 },
	});
	return { context, page: await context.newPage() };
}

async function importComic(page: Page) {
	await page.goto("/app/tabs/library");
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	await (await chooser).setFiles(COMIC.path);
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 60_000 });
	await expect(page.locator(`[data-book-title="${COMIC.title}"]`)).toHaveCount(1, {
		timeout: 60_000,
	});
}

const shoot = (page: Page, name: string) =>
	page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

async function shootBoth(page: Page, name: string) {
	for (const width of [390, 1280]) {
		await page.setViewportSize({ width, height: width > 600 ? 800 : 844 });
		// The sidebar slides in when the page widens; shoot once it has settled.
		await page.waitForTimeout(600);
		await shoot(page, `${name}-${width}`);
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		);
		expect(overflow).toBeLessThanOrEqual(0);
	}
}

test("a list read together: ask with the share, say yes on the copy, start and join #1", async ({
	browser,
}) => {
	test.setTimeout(240_000);
	const cy = await newPage(browser, "cy", 1280);
	const dee = await newPage(browser, "dee", 390);
	await importComic(cy.page);
	await importComic(dee.page);

	await cy.page.goto("/app/tabs/library/collections/new");
	await cy.page.getByRole("textbox", { name: "Name" }).fill(LIST);
	await cy.page.getByRole("switch", { name: "Keep in order" }).click();
	await cy.page.getByRole("button", { name: new RegExp(COMIC.title) }).click();
	await cy.page.getByRole("button", { name: "Create with 1 book" }).click();
	await cy.page.waitForURL(/collection=|collections\/[0-9a-f]+/);
	// The router JSON-quotes a search value that looks like a number.
	const id = (
		new URL(cy.page.url()).searchParams.get("collection") ??
		cy.page.url().match(/collections\/([0-9a-f]+)/)?.[1]
	)?.replaceAll('"', "");
	const cyList = `/app/tabs/library/collections/${id}`;
	await cy.page.goto(cyList);

	await cy.page.getByRole("button", { name: "Read together" }).first().click();
	const sheet = cy.page.getByTestId("share-collection-sheet");
	await expect(sheet.getByTestId("share-collection-together").getByRole("checkbox")).toBeChecked();
	await sheet.getByRole("radio", { name: /Dee/ }).check();
	await shoot(cy.page, "1-share-sheet-together-1280");
	const send = sheet.getByRole("button", { name: /^Share with Dee$/ });
	await send.click();
	const consent = sheet.getByRole("checkbox", { name: /I may share this list/ });
	const isAsked = await consent
		.waitFor({ state: "visible", timeout: 5_000 })
		.then(() => true)
		.catch(() => false);
	if (isAsked) {
		await consent.check();
		await send.click();
	}
	await expect(sheet).toBeHidden();

	await dee.page.goto("/app/tabs/social/inbox");
	await expect(dee.page.getByText(LIST, { exact: true })).toBeVisible();
	await dee.page.getByRole("button", { name: "Add to library" }).click();
	await dee.page.waitForURL(/\/collections\//);
	const deeList = new URL(dee.page.url()).pathname;
	const ask = dee.page.getByTestId("collection-read-ask");
	await expect(ask).toContainText("Cy asks to read this list together");
	await shootBoth(dee.page, "2-ask-on-copy");
	await ask.getByRole("button", { name: "Read together" }).click();

	const deeCard = dee.page.getByTestId("collection-read-card");
	await expect(deeCard).toContainText("Reading together with Cy");
	await expect(deeCard).toContainText("You · #1");
	await expect(deeCard).toContainText("Cy · #1");
	await expect(deeCard).toContainText("Nobody waits: either of you can read ahead.");
	await shootBoth(dee.page, "3-track-dee");

	await cy.page.reload();
	const cyCard = cy.page.getByTestId("collection-read-card");
	await expect(cyCard).toContainText("Reading together with Dee");
	await shootBoth(cy.page, "4-track-cy");
	await cyCard.getByRole("button", { name: "Start #1 together" }).click();
	await cy.page.waitForURL(/\/tabs\/reader\//);
	expect(new URL(cy.page.url()).searchParams.get("collection")?.replaceAll('"', "")).toBe(id);

	await dee.page.goto(deeList);
	const join = deeCard.getByRole("button", { name: "Join #1" });
	await expect(join).toBeVisible();
	await shootBoth(dee.page, "5-join-offer");
	await join.click();
	await dee.page.waitForURL(/\/tabs\/reader\//);

	await cy.page.goto(cyList);
	await expect(cyCard.getByTestId("collection-read-next")).toContainText("You read it together.");
	await shootBoth(cy.page, "6-together");

	await cy.context.close();
	await dee.context.close();
});
