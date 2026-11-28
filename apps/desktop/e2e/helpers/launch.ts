import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";

const APP_DIR = path.resolve(__dirname, "..", "..");
// Electron is not hoisted (pnpm-workspace.yaml), so Playwright cannot find it by itself.
const ELECTRON = createRequire(path.join(APP_DIR, "package.json"))("electron") as string;

export type LaunchedApp = { app: ElectronApplication; userDataDir: string };

/**
 * The app with a throwaway profile (or `profile` again, for a restart) and the e2e
 * seams on. Secrets go to a stand-in keyring unless `env` says otherwise: a test
 * never writes to the real keyring of the machine it runs on.
 */
export async function launchApp(
	extraArgs: string[] = [],
	profile?: string,
	env: Record<string, string> = {},
): Promise<LaunchedApp> {
	const userDataDir = profile ?? (await mkdtemp(path.join(os.tmpdir(), "lesefluss-desktop-e2e-")));
	const headless = process.env.LESEFLUSS_E2E_HEADED ? [] : ["--ozone-platform=headless"];
	const app = await _electron.launch({
		executablePath: ELECTRON,
		args: [".", ...headless, ...extraArgs],
		cwd: APP_DIR,
		env: {
			...process.env,
			LESEFLUSS_E2E: "1",
			LESEFLUSS_E2E_USERDATA: userDataDir,
			XDG_CONFIG_HOME: userDataDir,
			LESEFLUSS_E2E_KEYRING: "fake",
			...env,
		} as Record<string, string>,
	});
	return { app, userDataDir };
}

export async function appWindow(app: ElectronApplication): Promise<Page> {
	const page = await app.firstWindow();
	await page.waitForLoadState("domcontentloaded");
	return page;
}

export async function closeApp(
	launched?: LaunchedApp,
	{ keepProfile = false } = {},
): Promise<void> {
	if (!launched) return;
	try {
		await launched.app.close();
	} finally {
		if (!keepProfile) await rm(launched.userDataDir, { recursive: true, force: true });
	}
}

/** Past the first-run setup to the library. */
export async function reachLibrary(page: Page): Promise<void> {
	const skip = page.getByRole("button", { name: "Skip setup" });
	const library = page.getByRole("heading", { name: "Library" }).first();
	await skip.or(library).first().waitFor({ timeout: 30_000 });
	if (await skip.isVisible()) await skip.click();
	await library.waitFor();
}

export async function externalOpens(app: ElectronApplication): Promise<string[]> {
	return app.evaluate(
		() =>
			(globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: { externalOpens: string[] } })
				.__LESEFLUSS_E2E__?.externalOpens ?? [],
	);
}
