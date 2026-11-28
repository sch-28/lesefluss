import { expect, test } from "@playwright/test";
import { appWindow, closeApp, externalOpens, type LaunchedApp, launchApp } from "../helpers/launch";

let launched: LaunchedApp;
test.beforeAll(async () => {
	launched = await launchApp();
});
test.afterAll(async () => {
	await closeApp(launched);
});

test("a link to a web page opens in the system browser and the window stays", async () => {
	const page = await appWindow(launched.app);
	// Settled first: the app's own start redirect must not count as the window moving.
	await page.getByRole("button", { name: "Skip setup" }).click({ timeout: 30_000 });
	await page.getByRole("heading", { name: "Library" }).first().waitFor();
	const before = page.url();
	await page.evaluate(() => {
		const link = document.createElement("a");
		link.href = "https://example.com/opened-in-tab";
		link.target = "_blank";
		link.rel = "noreferrer";
		document.body.append(link);
		link.click();
		link.remove();
	});
	await page.evaluate(() => {
		window.location.href = "https://example.com/navigated";
	});
	await expect
		.poll(() => externalOpens(launched.app))
		.toEqual(["https://example.com/opened-in-tab", "https://example.com/navigated"]);
	expect(page.url()).toBe(before);
	expect(launched.app.windows()).toHaveLength(1);
});

test("the bridge opens a web page and refuses every other scheme", async () => {
	const page = await appWindow(launched.app);
	const refused = await page.evaluate(async () => {
		const bridge = (
			window as unknown as { __LESEFLUSS_DESKTOP__: { openExternal(url: string): Promise<void> } }
		).__LESEFLUSS_DESKTOP__;
		await bridge.openExternal("https://example.com/from-the-bridge");
		const results: boolean[] = [];
		for (const url of [
			"file:///etc/passwd",
			"javascript:alert(1)",
			"lesefluss://x",
			"mailto:a@b.c",
		]) {
			results.push(
				await bridge.openExternal(url).then(
					() => false,
					() => true,
				),
			);
		}
		return results;
	});
	expect(refused).toEqual([true, true, true, true]);
	const opens = await externalOpens(launched.app);
	expect(opens).toContain("https://example.com/from-the-bridge");
	expect(opens).not.toContain("file:///etc/passwd");
});
