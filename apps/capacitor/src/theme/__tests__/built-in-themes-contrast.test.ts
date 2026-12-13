import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_REGISTRY } from "../registry";

const css = readFileSync(resolve(__dirname, "../themes.css"), "utf8");

function tokensOf(selector: string): Record<string, string> {
	const start = css.indexOf(`${selector} {`);
	expect(start, `${selector} block`).toBeGreaterThan(-1);
	const body = css.slice(start, css.indexOf("}", start));
	return Object.fromEntries(
		[...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
	);
}

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5]
		.map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
		.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

const TEXT_PAIRS: [fg: string, bg: string][] = [
	["foreground", "background"],
	["foreground", "card"],
	["foreground", "muted"],
	["muted-foreground", "background"],
	["muted-foreground", "card"],
	["muted-foreground", "muted"],
	["primary-foreground", "primary"],
	["primary", "background"],
	["destructive-foreground", "destructive"],
	["destructive", "background"],
	["sidebar-foreground", "sidebar"],
	["sidebar-accent-foreground", "sidebar-accent"],
	["reading-text", "background"],
	["reading-heading", "background"],
	["reading-muted", "background"],
	["warning", "background"],
	["info", "background"],
];

const UI_PAIRS: [fg: string, bg: string][] = [
	["primary", "card"],
	["ring", "background"],
	["progress-fill", "progress-track"],
];

const added = THEME_REGISTRY.filter((t) =>
	t.classes.some((c) => c.startsWith("theme-") && c !== "theme-sepia"),
);

describe("the built-in themes in themes.css", () => {
	it("has a block for every registry theme it styles", () => {
		expect(added.map((t) => t.id).length).toBeGreaterThanOrEqual(6);
	});

	for (const theme of added) {
		const selector = theme.classes.map((c) => `.${c}`).join("");
		it(`${theme.label}: text at 4.5:1 and controls at 3:1, the registry's background its own`, () => {
			const tokens = tokensOf(selector);
			expect(tokens.background).toBe(theme.background);
			for (const [fg, bg] of TEXT_PAIRS) {
				expect(contrast(tokens[fg], tokens[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
			}
			for (const [fg, bg] of UI_PAIRS) {
				expect(contrast(tokens[fg], tokens[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
			}
		});
	}
});
