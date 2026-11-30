import { expect, test } from "@playwright/test";
import { buildEpubBuffer } from "../../../../packages/book-import/src/test-fixtures/build-epub";
import { plainBookFixture } from "../../../capacitor/e2e/helpers/plain-book";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
});

test("a book picked from disk lands in the library and opens in the reader, also after a restart", async () => {
	test.setTimeout(120_000);
	const fixture = plainBookFixture();
	const title = fixture.title ?? "Plain Text";
	launched = await launchApp();
	let page = await appWindow(launched.app);
	await reachLibrary(page);

	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	await (await chooser).setFiles({
		name: "plain.epub",
		mimeType: "application/epub+zip",
		buffer: await buildEpubBuffer(fixture),
	});
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 30_000 });
	const card = page.locator(`[data-book-title="${title}"]`);
	await expect(card).toHaveCount(1, { timeout: 30_000 });

	await card.click();
	await page.waitForURL(/\/tabs\/reader\//);
	await expect(page.getByText("w0x0", { exact: false }).first()).toBeVisible({ timeout: 30_000 });

	const profile = launched.userDataDir;
	await launched.app.close();
	launched = await launchApp([], profile);
	page = await appWindow(launched.app);
	await page.goto("app://localhost/tabs/library");
	await reachLibrary(page);
	await expect(page.locator(`[data-book-title="${title}"]`)).toHaveCount(1);
	await page.locator(`[data-book-title="${title}"]`).click();
	await page.waitForURL(/\/tabs\/reader\//);
	await expect(page.getByText("w0x0", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
});
