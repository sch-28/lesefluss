import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import baseConfig from "./vite.config";

/**
 * App code against the real web sync server on a throwaway Postgres:
 *
 *   DATABASE_URL=<throwaway database> pnpm test:integration
 *
 * Without DATABASE_URL every suite skips. `~` is the web app's own alias, so
 * its route handlers load as they do there.
 */
export default defineConfig({
	...baseConfig,
	resolve: {
		alias: {
			...baseConfig.resolve?.alias,
			"~": fileURLToPath(new URL("../web/src", import.meta.url)),
		},
	},
	test: {
		...baseConfig.test,
		include: ["src/**/*.integration.test.ts"],
		exclude: ["**/node_modules/**"],
		environment: "node",
		testTimeout: 60_000,
		hookTimeout: 60_000,
	},
});
