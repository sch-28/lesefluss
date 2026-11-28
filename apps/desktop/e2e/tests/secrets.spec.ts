import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	ACCOUNT,
	fakeSyncServer,
	openCloudSync,
	signInThroughBrowser,
	TOKEN,
} from "../helpers/fake-sync";
import {
	appWindow,
	closeApp,
	externalOpens,
	type LaunchedApp,
	launchApp,
	reachLibrary,
} from "../helpers/launch";

const secretsFile = (launched: LaunchedApp) => path.join(launched.userDataDir, "secrets.json");
const localStorageText = (page: Page) =>
	page.evaluate(() => JSON.stringify(Object.entries(localStorage)));

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
});

test("sign-in keeps the token encrypted in secrets.json and out of localStorage; sign-out removes it", async () => {
	launched = await launchApp();
	const page = await appWindow(launched.app);
	const { signOuts } = await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await signInThroughBrowser(launched.app, page);

	const file = secretsFile(launched);
	await expect.poll(() => existsSync(file)).toBe(true);
	const raw = readFileSync(file, "utf8");
	expect(JSON.parse(raw).sync_token).toMatch(/^enc:v1:/);
	expect(raw).not.toContain(TOKEN);
	expect(await localStorageText(page)).not.toContain(TOKEN);

	await page
		.getByRole("button", { name: /^Sign out/ })
		.first()
		.click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
	await expect(page.getByRole("button", { name: /Continue in your browser/ })).toBeVisible();
	await expect.poll(() => signOuts).toContain(`Bearer ${TOKEN}`);
	await expect
		.poll(() => (existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, "utf8"))) : []))
		.toEqual([]);
	expect(await localStorageText(page)).not.toContain(TOKEN);
});

test("resetting the app removes every secret", async () => {
	launched = await launchApp();
	const page = await appWindow(launched.app);
	await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await signInThroughBrowser(launched.app, page);
	const file = secretsFile(launched);
	await expect.poll(() => existsSync(file)).toBe(true);
	const profile = launched.userDataDir;
	await closeApp(launched, { keepProfile: true });

	// A database that cannot open is where the app offers its reset.
	for (const suffix of ["-wal", "-shm"])
		rmSync(path.join(profile, `lesefluss.db${suffix}`), { force: true });
	writeFileSync(path.join(profile, "lesefluss.db"), "not a database ".repeat(400));
	launched = await launchApp([], profile);
	const restarted = await appWindow(launched.app);
	await restarted.getByRole("button", { name: "Reset app data" }).click();
	await reachLibrary(restarted);
	expect(existsSync(file)).toBe(false);
});

test("without a keyring, browser sign-in says to install one before the browser opens", async () => {
	launched = await launchApp([], undefined, { LESEFLUSS_E2E_KEYRING: "none" });
	const page = await appWindow(launched.app);
	await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await page.getByRole("button", { name: /Continue in your browser/ }).click();
	await expect(page.getByText(/no keyring found/).first()).toBeVisible();
	await expect(page.getByText(/Install GNOME Keyring or KWallet/).first()).toBeVisible();
	expect(await externalOpens(launched.app)).toEqual([]);
	expect(existsSync(secretsFile(launched))).toBe(false);
});

test("without a keyring, phone sign-in stores no token and ends the session it was given", async () => {
	launched = await launchApp([], undefined, { LESEFLUSS_E2E_KEYRING: "none" });
	const page = await appWindow(launched.app);
	const { signOuts } = await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await page.getByRole("button", { name: /Sign in with your phone/ }).click();
	await expect(page.getByText(/no keyring found/).first()).toBeVisible({ timeout: 15_000 });
	expect(existsSync(secretsFile(launched))).toBe(false);
	expect(await localStorageText(page)).not.toContain(TOKEN);
	await expect.poll(() => signOuts).toContain(`Bearer ${TOKEN}`);
	await expect(page.getByText(ACCOUNT)).toHaveCount(0);
});
