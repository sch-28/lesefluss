import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../reader.css"), "utf8");

/** The declarations of the rule whose selector list holds `selector`. */
function ruleFor(selector: string): string {
	for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g))
		if (selectors.split(",").some((s) => s.trim() === selector)) return body;
	throw new Error(`no rule for ${selector}`);
}

describe("reader.css", () => {
	it("keeps a heading, the chapter title too, on the page of what follows it (LESE-359)", () => {
		for (const heading of [".lf-section h2", ".lf-heading"])
			expect(ruleFor(heading), heading).toMatch(/break-after:\s*avoid/);
	});

	it("draws no grid for a layout table and keeps it for a data table (LESE-359)", () => {
		expect(ruleFor(".lf-section .lf-layout-table > tr > td")).toMatch(/border:\s*0/);
		expect(ruleFor(".lf-section td")).toMatch(/border:\s*1px solid/);
	});
});
