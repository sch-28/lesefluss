import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	ACCOUNT,
	browserSignInUrl,
	fakeSyncServer,
	openCloudSync,
	returnFromBrowser,
	SYNC,
} from "../helpers/fake-sync";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

const challengeFor = (verifier: string) =>
	createHash("sha256").update(verifier).digest("base64url");

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
});

test("browser sign-in opens the system browser and redeems the returned code with the app's verifier", async () => {
	launched = await launchApp();
	const { app } = launched;
	const page = await appWindow(app);
	const server = await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await expect(page.getByRole("button", { name: /Sign in with email and password/ })).toBeVisible();
	await page.getByRole("button", { name: /Continue in your browser/ }).click();

	const signIn = await browserSignInUrl(app);
	expect(signIn.origin).toBe(SYNC);
	expect(signIn.searchParams.get("app")).toBe("desktop");
	const state = signIn.searchParams.get("state") ?? "";
	const challenge = signIn.searchParams.get("challenge") ?? "";
	expect(state).not.toBe("");
	expect(challenge).not.toBe("");

	const callback = `lesefluss://auth-callback?code=one-time-code&state=${state}`;
	await returnFromBrowser(app, callback);
	await expect(page.getByText(ACCOUNT).first()).toBeVisible();
	expect(server.exchanges).toHaveLength(1);
	expect(server.exchanges[0].code).toBe("one-time-code");
	expect(challengeFor(server.exchanges[0].verifier)).toBe(challenge);

	const secrets = path.join(launched.userDataDir, "secrets.json");
	await expect.poll(() => existsSync(secrets)).toBe(true);
	const stored = JSON.parse(readFileSync(secrets, "utf8")) as Record<string, string>;
	expect(stored.sync_token).toMatch(/^enc:v1:/);
	expect(Object.keys(stored)).toEqual(["sync_token"]);

	// The same code and state delivered again (a second launch, another handler) redeem nothing,
	// and a late link while signed in passes silently (LESE-405): no error, still signed in.
	await returnFromBrowser(app, `${callback}&again=1`);
	// Nothing visible marks a dropped link, so give it the time a handled one takes to show.
	await page.waitForTimeout(1500);
	await expect(page.getByText("Sign-in rejected: invalid state")).toHaveCount(0);
	await expect(page.getByText(ACCOUNT).first()).toBeVisible();
	expect(server.exchanges).toHaveLength(1);
});

test("signed out, a callback with a state the app did not issue is rejected and never exchanged", async () => {
	launched = await launchApp();
	const { app } = launched;
	const page = await appWindow(app);
	const server = await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await page.getByRole("button", { name: /Continue in your browser/ }).click();
	await browserSignInUrl(app);

	await returnFromBrowser(app, "lesefluss://auth-callback?code=caught-code&state=forged");
	await expect(page.getByText("Sign-in rejected: invalid state").first()).toBeVisible();
	expect(server.exchanges).toEqual([]);
	const secrets = path.join(launched.userDataDir, "secrets.json");
	await expect
		.poll(() => Object.keys(JSON.parse(readFileSync(secrets, "utf8")) as object))
		.not.toContain("sync_auth_verifier");
	await expect(page.getByRole("button", { name: /Continue in your browser/ })).toBeEnabled();
});

test("phone sign-in shows the code and QR and signs in once the phone confirms", async () => {
	launched = await launchApp();
	const page = await appWindow(launched.app);
	const server = await fakeSyncServer(page);
	await reachLibrary(page);
	await openCloudSync(page);
	await page.getByRole("button", { name: /Sign in with your phone/ }).click();

	const dialog = page.getByRole("dialog", { name: "Sign in with your phone" });
	await expect(dialog.getByTestId("device-link-qr")).toBeVisible();
	await expect(dialog.getByText("ABCD-2345")).toBeVisible();
	await expect(page.getByText(ACCOUNT).first()).toBeVisible({ timeout: 15_000 });
	expect(server.polls()).toBeGreaterThanOrEqual(2);
});
