import { expect, type Page, test } from "@playwright/test";
import {
	MOCK_EMAIL,
	mockDeviceSignIn,
	mockPasswordSignIn,
	mockSessionAndSync,
} from "./helpers/auth-mock";
import { resetStorage } from "./helpers/seed";

const syncWarnings = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
	const warnings: string[] = [];
	syncWarnings.set(page, warnings);
	page.on("console", (msg) => {
		if (msg.type() === "warning" && msg.text().includes("page marks")) warnings.push(msg.text());
	});
	await resetStorage(page);
	await page.goto("/");
	await page.waitForURL(/\/onboarding/, { timeout: 10_000 });
	await page.getByRole("button", { name: "Skip setup" }).click();
	await page.waitForURL(/\/tabs\/library/, { timeout: 10_000 });
	await mockSessionAndSync(page);
});

/** The first sync after a sign-in reached the end; a failed one leaves "Last synced never" and a sync error. */
async function expectFirstSyncDone(page: Page) {
	await expect(page.getByText(/^Last synced /)).toHaveText("Last synced just now", {
		timeout: 10_000,
	});
	await expect(page.getByText(/Sync is paused/)).toHaveCount(0);
	expect(syncWarnings.get(page)).toEqual([]);
}

test("signs in with email and password from Settings > Sync", async ({ page }) => {
	await mockPasswordSignIn(page);
	await page.goto("/tabs/settings/sync");
	await page.getByRole("button", { name: "Sign in with email and password" }).click();

	await page.getByLabel("Email", { exact: true }).fill(MOCK_EMAIL);
	await page.getByLabel("Password", { exact: true }).fill("hunter22");
	await page.getByRole("button", { name: "Sign in", exact: true }).click();

	await expect(page.getByText(`Signed in as ${MOCK_EMAIL}`)).toBeVisible({ timeout: 10_000 });
	await expect(page.getByText("Sign out")).toBeVisible();
	await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
	await expectFirstSyncDone(page);
});

test("signs in with the phone: a code and QR, then signed in once the server approves", async ({
	page,
}) => {
	await mockDeviceSignIn(page, { pendingPolls: 2 });
	await page.goto("/tabs/settings/sync");
	await page.getByRole("button", { name: "Sign in with your phone" }).click();

	const dialog = page.getByRole("dialog");
	await expect(dialog.getByText("ABCD-2345")).toBeVisible();
	await expect(dialog.getByTestId("device-link-qr")).toBeVisible();
	await expect(dialog.getByText("Waiting for confirmation…")).toBeVisible();

	await expect(page.getByText(`Signed in as ${MOCK_EMAIL}`)).toBeVisible({ timeout: 15_000 });
	await expect(dialog).toHaveCount(0);
	await expect(page.getByText("Sign out")).toBeVisible();
	await expectFirstSyncDone(page);
});
