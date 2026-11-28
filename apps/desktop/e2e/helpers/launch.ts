import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";

const APP_DIR = path.resolve(__dirname, "..", "..");
// Electron is not hoisted (pnpm-workspace.yaml), so Playwright cannot find it by itself.
const ELECTRON = createRequire(path.join(APP_DIR, "package.json"))("electron") as string;

export type LaunchedApp = { app: ElectronApplication; userDataDir: string };

/** The app with a throwaway profile and the e2e seams on. */
export async function launchApp(extraArgs: string[] = []): Promise<LaunchedApp> {
	const userDataDir = await mkdtemp(path.join(os.tmpdir(), "lesefluss-desktop-e2e-"));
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
		} as Record<string, string>,
	});
	return { app, userDataDir };
}

export async function appWindow(app: ElectronApplication): Promise<Page> {
	const page = await app.firstWindow();
	await page.waitForLoadState("domcontentloaded");
	return page;
}

export async function closeApp(launched?: LaunchedApp): Promise<void> {
	if (!launched) return;
	try {
		await launched.app.close();
	} finally {
		await rm(launched.userDataDir, { recursive: true, force: true });
	}
}

export async function externalOpens(app: ElectronApplication): Promise<string[]> {
	return app.evaluate(
		() =>
			(globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: { externalOpens: string[] } })
				.__LESEFLUSS_E2E__?.externalOpens ?? [],
	);
}
