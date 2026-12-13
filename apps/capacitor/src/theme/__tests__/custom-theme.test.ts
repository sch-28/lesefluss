import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, mix, withContrast } from "../color";
import {
	contrastChecks,
	DEFAULT_CUSTOM_COLORS,
	deriveThemeTokens,
	isHardToRead,
	uniqueThemeName,
} from "../custom-theme";

const themesCss = readFileSync(resolve(__dirname, "../themes.css"), "utf8");
const builtInTokens = [...new Set(themesCss.match(/--[a-z0-9-]+(?=:)/g))];

describe("contrast maths", () => {
	it("matches the WCAG reference ratios", () => {
		expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
		expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
		expect(contrastRatio("#ffffff", "#777777")).toBeCloseTo(4.48, 2);
		expect(contrastRatio("#c94b2a", "#c94b2a")).toBe(1);
	});

	it("mixes from one end to the other", () => {
		expect(mix("#102030", "#f0e0d0", 0)).toBe("#102030");
		expect(mix("#102030", "#f0e0d0", 1)).toBe("#f0e0d0");
	});

	it("pushes a colour until it reaches the ratio", () => {
		const pushed = withContrast("#999999", "#ffffff", 4.5);
		expect(contrastRatio(pushed, "#ffffff")).toBeGreaterThanOrEqual(4.5);
	});
});

describe("deriveThemeTokens", () => {
	it.each(["light", "dark"] as const)("sets every token a built-in %s theme sets", (side) => {
		const tokens = deriveThemeTokens(side, DEFAULT_CUSTOM_COLORS[side]);
		for (const name of builtInTokens) expect(tokens, name).toHaveProperty(name);
	});

	it("keeps the four colours and reads small text at 4.5:1", () => {
		const colors = DEFAULT_CUSTOM_COLORS.light;
		const tokens = deriveThemeTokens("light", colors);
		expect(tokens["--background"]).toBe(colors.background);
		expect(tokens["--foreground"]).toBe(colors.foreground);
		expect(tokens["--card"]).toBe(colors.surface);
		expect(tokens["--primary"]).toBe(colors.accent);
		expect(contrastRatio(tokens["--muted-foreground"], tokens["--muted"])).toBeGreaterThanOrEqual(
			4.5,
		);
		expect(contrastRatio(tokens["--reading-muted"], colors.background)).toBeGreaterThanOrEqual(4.5);
	});
});

describe("contrast checks", () => {
	it("passes the defaults", () => {
		for (const side of ["light", "dark"] as const) {
			const colors = DEFAULT_CUSTOM_COLORS[side];
			expect(isHardToRead(colors)).toBe(false);
			for (const check of contrastChecks(colors)) {
				expect(check.ratio, `${side} ${check.id}`).toBeGreaterThanOrEqual(check.aim);
			}
		}
	});

	it("flags text below 3:1 on the page or on a card", () => {
		const light = DEFAULT_CUSTOM_COLORS.light;
		expect(isHardToRead({ ...light, foreground: "#bbbbbb" })).toBe(true);
		expect(isHardToRead({ ...light, surface: "#333333" })).toBe(true);
		expect(isHardToRead({ ...light, accent: light.background })).toBe(false);
	});
});

describe("uniqueThemeName", () => {
	it("numbers a taken name, case-blind, and stays within the limit", () => {
		expect(uniqueThemeName("Dusk", ["Dawn"])).toBe("Dusk");
		expect(uniqueThemeName("Dusk", ["dusk", "Dusk (2)"])).toBe("Dusk (3)");
		const long = "x".repeat(40);
		const next = uniqueThemeName(long, [long]);
		expect(next).toBe(`${"x".repeat(36)} (2)`);
	});
});
