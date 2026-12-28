import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(__dirname, path), "utf8");
const variables = read("../variables.css");
const readerCss = read("../../reader/dom/reader.css");

const COLORS = ["yellow", "blue", "orange", "pink"] as const;

function block(css: string, selector: string): string {
	const start = css.indexOf(`${selector} {`);
	if (start < 0) throw new Error(`no rule for ${selector}`);
	return css.slice(start, css.indexOf("}", start));
}

function token(name: string): string {
	const value = block(variables, ".dark.high-contrast").match(
		new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"),
	)?.[1];
	if (!value) throw new Error(`.dark.high-contrast has no hex ${name}`);
	return value;
}

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

describe("reader highlights carry a cue besides their fill (LESE-242)", () => {
	it.each([
		["high contrast", ".high-contrast"],
		["e-ink", "html.eink"],
	])("%s tells the four colours apart by the underline's style, never the glossary's dotted", (_, theme) => {
		const styles = COLORS.map((color) => {
			const rule = block(readerCss, `${theme} ::highlight(lf-highlight-${color})`);
			return rule.match(
				/underline (solid|double|dashed|wavy) \dpx (#[0-9a-f]{6}|var\(--foreground\))/i,
			)?.[1];
		});
		expect(styles.every(Boolean)).toBe(true);
		expect(new Set(styles).size).toBe(COLORS.length);
	});

	it("e-ink keeps every highlight apart from the active word's and a search hit's underline", () => {
		const decoration = (selector: string) =>
			block(readerCss, selector)
				.match(/text-decoration:\s*([^;]+);/)?.[1]
				.replace(/\bsolid /, "")
				.replace(/ var\(--foreground\)$/, "");
		const cues = [
			decoration("::highlight(lf-active)"),
			decoration("html.eink ::highlight(lf-search)"),
		];
		expect(cues.every(Boolean)).toBe(true);
		for (const color of COLORS) {
			const own = decoration(`html.eink ::highlight(lf-highlight-${color})`);
			expect(cues, color).not.toContain(own);
		}
	});

	it("e-ink draws every underline in the ink colour", () => {
		for (const color of COLORS)
			expect(block(readerCss, `html.eink ::highlight(lf-highlight-${color})`), color).toMatch(
				/var\(--foreground\)/,
			);
	});
});

describe("high contrast switch (LESE-242)", () => {
	it("draws the off track's edge at 3:1 on the sheet behind it", () => {
		const rule = block(variables, '.high-contrast [data-slot="switch"][data-state="unchecked"]');
		expect(rule).toMatch(/border-color:\s*var\(--border\)/);
		expect(contrast(token("--border"), token("--popover"))).toBeGreaterThanOrEqual(3);
		expect(contrast(token("--border"), token("--background"))).toBeGreaterThanOrEqual(3);
	});
});

describe("sliders and chips on a sheet (LESE-431)", () => {
	const THEMES = ":is(.theme-sepia, .high-contrast)";
	const tokens = read("../../../../../packages/ui/src/styles/tokens.css");

	it("keep a visible shape where the theme's muted fill is the sheet's own colour", () => {
		expect(
			block(variables, `${THEMES} :is([data-slot="slider-track"], [data-slot="progress"])`),
		).toMatch(/background-color:\s*var\(--border\)/);
		expect(block(variables, `${THEMES} .chip:not(.chip-selected, .border)`)).toMatch(
			/outline:\s*1px solid var\(--border\)/,
		);
		for (const [css, selector] of [
			[tokens, ".theme-sepia"],
			[variables, ".dark.high-contrast"],
		]) {
			const value = (name: string) =>
				block(css, selector).match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1] ?? "";
			expect(contrast(value("--border"), value("--popover")), selector).toBeGreaterThan(1.5);
		}
	});
});

describe("the resting progress line (LESE-247)", () => {
	const css = read("../monochrome.css")
		.replace(/\s+/g, " ")
		.replace(/\( | \)/g, (m) => m.trim());
	const RESTING =
		".reader-progress-bar--resting:not(:has([data-tab-focus], :where(.reader-discussion-tick:focus-visible)))";
	const fullStrength = css.indexOf(
		"html.eink :is(.reader-progress-bar--collapsed, .reader-progress-bar--resting) .reader-progress-fill-track, .high-contrast :is(.reader-progress-bar--collapsed, .reader-progress-bar--resting) .reader-progress-fill-track { opacity: 1; }",
	);

	it("is drawn at full strength in e-ink and high contrast, in both readers", () => {
		expect(fullStrength).toBeGreaterThan(-1);
	});

	it("comes after the dimmed rules, which high contrast's selector only ties", () => {
		for (const dimmed of [
			".reader-progress-bar--collapsed .reader-progress-fill-track { opacity: 0.4; }",
			`${RESTING} .reader-progress-fill-track { opacity: 0.4; }`,
		]) {
			const at = css.indexOf(dimmed);
			expect(at, dimmed).toBeGreaterThan(-1);
			expect(at, dimmed).toBeLessThan(fullStrength);
		}
	});

	it("is resting by one attribute's weight only, so the tie still holds", () => {
		const resting = css.match(/\.reader-progress-bar--resting:not\(:has\([^{]*?\)\)\)?/g) ?? [];
		expect(resting.length).toBeGreaterThan(5);
		expect(new Set(resting), "a class inside :has() would outweigh high contrast's rule").toEqual(
			new Set([RESTING]),
		);
	});

	it("hides the discussion ticks until the bar opens or a tick takes Tab focus (LESE-254)", () => {
		expect(css).toContain(
			`${RESTING} .reader-discussion-ticks { opacity: 0; pointer-events: none; }`,
		);
	});
});

describe("the keyboard's comment button (LESE-254)", () => {
	it("shows when focused: it undoes every part of sr-only, Tailwind 4's clip-path too", () => {
		const rule = block(read("../monochrome.css"), ".reader-discussion-sr:focus-visible");
		for (const reset of [
			"clip: auto",
			"clip-path: none",
			"width: auto",
			"height: auto",
			"overflow: visible",
		])
			expect(rule, reset).toContain(`${reset} !important`);
	});
});

describe("the cropped PDF page break on e-ink (LESE-417)", () => {
	it("draws in full black at 2 px, not the 1 px grey of a screen", () => {
		const rule = block(read("../eink.css"), "html.eink [data-page-break]");
		expect(rule).toMatch(/border-top:\s*2px dashed var\(--foreground\)/);
	});
});
