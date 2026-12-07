import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import { signDigest } from "../../scripts/update-signing.mjs";
import { appWindow, closeApp, externalOpens, type LaunchedApp, launchApp } from "../helpers/launch";

// A throwaway key made here: the real signing key never exists outside CI's secret.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const PUBLIC_KEY_B64 = publicKey
	.export({ format: "der", type: "spki" })
	.subarray(-32)
	.toString("base64");
const VERSION = "99.0.0";

let launched: LaunchedApp | undefined;
let downloadDir: string;

test.beforeEach(async () => {
	downloadDir = await mkdtemp(path.join(os.tmpdir(), "lesefluss-update-e2e-"));
});
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
	await rm(downloadDir, { recursive: true, force: true });
});

async function launchWithFeed(opts: {
	kind: "appimage" | "deb";
	signature: "valid" | "wrong" | "none";
}): Promise<{ file: string }> {
	const file = path.join(downloadDir, `Lesefluss-${VERSION}-x86_64.AppImage`);
	const bytes = Buffer.from("the next AppImage");
	await writeFile(file, bytes);
	const digest = createHash("sha512").update(bytes).digest();
	const signature =
		opts.signature === "none"
			? null
			: signDigest(VERSION, digest, opts.signature === "valid" ? privateKey : other.privateKey);
	launched = await launchApp([], undefined, {
		LESEFLUSS_E2E_UPDATE: JSON.stringify({
			kind: opts.kind,
			version: VERSION,
			file,
			publicKey: PUBLIC_KEY_B64,
			signature,
		}),
	});
	return { file };
}

function updateRecord(app: ElectronApplication) {
	return app.evaluate(() => {
		const state = (
			globalThis as typeof globalThis & {
				__LESEFLUSS_E2E__?: { updateInstalls: string[]; signatureFetches: string[] };
			}
		).__LESEFLUSS_E2E__;
		return { installs: state?.updateInstalls ?? [], fetches: state?.signatureFetches ?? [] };
	});
}

test("an AppImage with a valid signature installs after Restart", async () => {
	await launchWithFeed({ kind: "appimage", signature: "valid" });
	const app = (launched as LaunchedApp).app;
	const page = await appWindow(app);
	await expect(page.getByText("Update available")).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText(`Version ${VERSION} is ready to install`)).toBeVisible();
	await page.getByRole("button", { name: "Update", exact: true }).click();
	await expect(page.getByText("Update ready")).toBeVisible();
	expect((await updateRecord(app)).fetches).toEqual([
		`https://github.com/sch-28/lesefluss/releases/download/v${VERSION}/Lesefluss-${VERSION}-x86_64.AppImage.sig`,
	]);
	expect((await updateRecord(app)).installs).toEqual([]);
	await page.getByRole("button", { name: "Restart" }).click();
	await expect.poll(async () => (await updateRecord(app)).installs).toEqual([VERSION]);
});

for (const signature of ["wrong", "none"] as const) {
	test(`an AppImage with a ${signature === "wrong" ? "wrong" : "missing"} signature is refused and deleted`, async () => {
		const { file } = await launchWithFeed({ kind: "appimage", signature });
		const app = (launched as LaunchedApp).app;
		const page = await appWindow(app);
		await page.getByRole("button", { name: "Update", exact: true }).click({ timeout: 30_000 });
		await expect(
			page.getByText("Update failed: it could not be verified, so nothing was installed."),
		).toBeVisible();
		await expect(page.getByText("Update ready")).toHaveCount(0);
		expect(existsSync(file)).toBe(false);
		expect((await updateRecord(app)).installs).toEqual([]);
	});
}

test("a deb is sent to the release page and never downloads", async () => {
	const { file } = await launchWithFeed({ kind: "deb", signature: "none" });
	const app = (launched as LaunchedApp).app;
	const page = await appWindow(app);
	await expect(page.getByText(`Version ${VERSION} is out`)).toBeVisible({ timeout: 30_000 });
	await page.getByRole("button", { name: "Download" }).click();
	await expect
		.poll(() => externalOpens(app))
		.toEqual([`https://github.com/sch-28/lesefluss/releases/tag/v${VERSION}`]);
	expect(existsSync(file)).toBe(true);
	expect((await updateRecord(app)).fetches).toEqual([]);
});
