import { defineConfig } from "vitest/config";

// The e2e/ specs are Playwright's, not vitest's.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
