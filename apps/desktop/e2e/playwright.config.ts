import { defineConfig } from "@playwright/test";

// Launches the app's own Electron against dist/ and dist-electron/; no browser download.
// One worker: each spec owns the app and its single-instance lock.
export default defineConfig({
	testDir: "tests",
	fullyParallel: false,
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	reporter: "list",
	timeout: 60_000,
	expect: { timeout: 15_000 },
});
