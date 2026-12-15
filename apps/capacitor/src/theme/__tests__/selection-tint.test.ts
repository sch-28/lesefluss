import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(__dirname, path), "utf8");
const variables = read("../variables.css");
const readerCss = read("../../reader/dom/reader.css");

function block(css: string, selector: string): string {
	const start = css.indexOf(`${selector} {`);
	if (start < 0) throw new Error(`no rule for ${selector}`);
	return css.slice(start, css.indexOf("}", start));
}

const hex = (value: string) => [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));

function luminance(rgb: number[]): number {
	const [r, g, b] = rgb.map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number[], b: number[]): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

const mix = (top: number[], share: number, under: number[]) =>
	top.map((v, i) => v * share + under[i] * (1 - share));

const tintOf = (selector: string) => {
	const share = block(readerCss, selector).match(/var\(--reading-text\) (\d+)%/)?.[1];
	if (!share) throw new Error(`${selector} tints with no share of the reading text`);
	return Number(share) / 100;
};

const readingText = (selector: string) => {
	const value = block(variables, selector).match(/--reading-text:\s*(#[0-9a-f]{6})/i)?.[1];
	if (!value) throw new Error(`${selector} has no --reading-text`);
	return hex(value);
};

describe("a selection shows in dark themes and is no highlight (LESE-413.8 ac-6)", () => {
	// The darkest page each theme reads on: black in high contrast, near black in Dark.
	it.each([
		["Dark", ".dark ::highlight(lf-selection)", readingText(".dark"), [20, 17, 16]],
		[
			"High contrast",
			".high-contrast ::highlight(lf-selection)",
			readingText(".dark.high-contrast"),
			[0, 0, 0],
		],
	])("%s: the text view's tint stands off the page and keeps the text readable", (_, selector, text, page) => {
		const band = mix(text, tintOf(selector), page);
		expect(contrast(band, page), "the band shows against the page").toBeGreaterThanOrEqual(2);
		expect(contrast(text, band), "the selected text reads on the band").toBeGreaterThanOrEqual(4.5);
	});

	it("a PDF selection is a grey with no hue, so no theme's accent and none of the highlight colours", () => {
		const fill = block(readerCss, ".lf-page-selected").match(
			/background-color:\s*rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/,
		);
		expect(fill).not.toBeNull();
		const [r, g, b, alpha] = (fill ?? []).slice(1).map(Number);
		expect(r === g && g === b).toBe(true);
		const onWhite = mix([r, g, b], alpha, [255, 255, 255]);
		const onBlack = mix([r, g, b], alpha, [0, 0, 0]);
		expect(contrast(onWhite, [255, 255, 255]), "it shows on white paper").toBeGreaterThanOrEqual(
			1.5,
		);
		expect(contrast(onBlack, [0, 0, 0]), "and on dark paper").toBeGreaterThanOrEqual(2);
		expect(contrast([0, 0, 0], onWhite), "black print stays readable").toBeGreaterThanOrEqual(7);
	});
});
