import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/**
 * The position harness: the reader's saved word against an independent oracle,
 * in its scroll, page and jump lanes on the layout harness page and its
 * lifecycle lane in the app shell. `pnpm e2e:position` runs every lane, the
 * 1 fps tests too (the main suite leaves e2e/position out), and
 * exits non-zero on any failure, so a release step can gate on it.
 */
export default defineConfig({
	...base,
	testDir: "./e2e/position",
	fullyParallel: false,
	workers: 1,
	// framed-page lets a test retry only after a Chromium frame stall (LESE-243).
	retries: 1,
	grepInvert: undefined,
	testIgnore: undefined,
});
