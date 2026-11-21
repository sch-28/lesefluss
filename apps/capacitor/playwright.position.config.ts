import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/**
 * The position harness (LESE-103.3): the reader's saved word against an
 * independent oracle, on the layout harness page. `pnpm e2e:position`; it runs
 * the 1 fps lane too, which the main suite leaves to `pnpm e2e:lowfps`.
 */
export default defineConfig({
	...base,
	testDir: "./e2e/position",
	fullyParallel: false,
	workers: 1,
	grepInvert: undefined,
});
