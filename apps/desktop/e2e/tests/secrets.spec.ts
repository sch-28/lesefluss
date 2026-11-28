import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

const TOKEN = "e2e-session-token-7f3a";
const SYNC = "https://lesefluss.app";
const CORS = {
	"Access-Control-Allow-Origin": "app://localhost",
	"Access-Control-Allow-Credentials": "true",
	"Access-Control-Allow-Headers": "authorization, content-type",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

/** A stand-in account server: sign-in hands out TOKEN, everything else is down (never 401). */
async function fakeServer(page: Page): Promise<string[]> {
	const signOuts: string[] = [];
	await page.route(`${SYNC}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
		const json = (body: unknown) =>
			route.fulfill({
				status: 200,
				headers: CORS,
				contentType: "application/json",
				body: JSON.stringify(body),
			});
		if (url.pathname === "/api/auth/sign-in/email")
			return json({ token: TOKEN, user: { email: "reader@example.com" } });
		if (url.pathname === "/api/auth/get-session")
			return json({ user: { email: "reader@example.com" } });
		if (url.pathname === "/api/auth/sign-out") {
			signOuts.push(request.headers().authorization ?? "");
			return json({ success: true });
		}
		return route.fulfill({ status: 503, headers: CORS, body: "" });
	});
	return signOuts;
}

async function openCloudSync(page: Page): Promise<void> {
	await page.getByRole("link", { name: "Settings" }).first().click();
	await page
		.getByRole("link", { name: /Cloud sync/ })
		.first()
		.click();
}

async function signInWithPassword(page: Page): Promise<void> {
	await page.getByRole("button", { name: /^Sign in with email and password/ }).click();
	await page.getByLabel("Email").fill("reader@example.com");
	await page.getByLabel("Password").fill("correct horse");
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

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
	const signOuts = await fakeServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await signInWithPassword(page);
	await expect(page.getByText("reader@example.com").first()).toBeVisible();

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
	await expect(
		page.getByRole("button", { name: /^Sign in with email and password/ }),
	).toBeVisible();
	await expect.poll(() => signOuts).toContain(`Bearer ${TOKEN}`);
	await expect
		.poll(() => (existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, "utf8"))) : []))
		.toEqual([]);
	expect(await localStorageText(page)).not.toContain(TOKEN);
});

test("resetting the app removes every secret", async () => {
	launched = await launchApp();
	const page = await appWindow(launched.app);
	await fakeServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await signInWithPassword(page);
	await expect(page.getByText("reader@example.com").first()).toBeVisible();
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

test("without a keyring, sign-in says to install one and stores no token", async () => {
	launched = await launchApp([], undefined, { LESEFLUSS_E2E_KEYRING: "none" });
	const page = await appWindow(launched.app);
	const signOuts = await fakeServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await signInWithPassword(page);
	await expect(page.getByText(/no keyring found/).first()).toBeVisible();
	await expect(page.getByText(/Install GNOME Keyring or KWallet/).first()).toBeVisible();
	expect(existsSync(secretsFile(launched))).toBe(false);
	expect(await localStorageText(page)).not.toContain(TOKEN);
	// The session the server issued is ended rather than left alive.
	await expect.poll(() => signOuts).toContain(`Bearer ${TOKEN}`);
});
