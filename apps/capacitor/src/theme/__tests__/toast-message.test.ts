import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../toast.css"), "utf8");

describe("the toast message", () => {
	it("shows its whole text, however many lines it takes", () => {
		const rule = css.match(/\.toast-message\s*\{([^}]*)\}/)?.[1];
		expect(rule).toBeDefined();
		expect(rule).not.toMatch(/line-clamp|max-height|text-overflow|-webkit-box/);
		expect(rule).toContain("overflow-wrap: anywhere");
	});
});
