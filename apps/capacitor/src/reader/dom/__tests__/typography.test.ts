import { describe, expect, it } from "vitest";
import { applyTypography, type Typography } from "../typography";

const base: Typography = {
	fontFamily: "Literata, Georgia, serif",
	fontSizePx: 18,
	lineHeight: 1.8,
	isBold: false,
	letterSpacing: 0,
	wordSpacing: 0,
	paragraphSpacing: 1.1,
	isJustified: false,
	hyphenation: null,
	columnPx: 616,
	marginPx: 20,
	lang: "de",
	formatting: "full",
};

describe("applyTypography", () => {
	it("puts the settings on the host as the variables reader.css reads", () => {
		const host = document.createElement("div");
		applyTypography(host, { ...base, isBold: true, letterSpacing: 0.04, isJustified: true });
		const style = host.style;
		expect(style.fontFamily).toContain("Literata");
		expect(style.fontSize).toBe("18px");
		expect(style.getPropertyValue("--reader-line-height")).toBe("1.8");
		expect(style.getPropertyValue("--reader-font-weight")).toBe("700");
		expect(style.getPropertyValue("--reader-letter-spacing")).toBe("0.04em");
		expect(style.getPropertyValue("--reader-paragraph-spacing")).toBe("1.1em");
		expect(style.getPropertyValue("--reader-text-align")).toBe("justify");
		expect(style.getPropertyValue("--reader-hyphens")).toBe("auto");
		expect(style.getPropertyValue("--lf-column")).toBe("616px");
		expect(style.getPropertyValue("--lf-margin")).toBe("20px");
		expect(host.lang).toBe("de");
		expect(host.dataset.formatting).toBe("full");
	});

	it("lets the hyphenation switch override what the alignment implies", () => {
		const host = document.createElement("div");
		applyTypography(host, { ...base, isJustified: true, hyphenation: false });
		expect(host.style.getPropertyValue("--reader-text-align")).toBe("justify");
		expect(host.style.getPropertyValue("--reader-hyphens")).toBe("");
		applyTypography(host, { ...base, isJustified: false, hyphenation: true });
		expect(host.style.getPropertyValue("--reader-hyphens")).toBe("auto");
	});

	it("clears what a later change turns off", () => {
		const host = document.createElement("div");
		applyTypography(host, { ...base, isBold: true, wordSpacing: 0.2, isJustified: true });
		applyTypography(host, { ...base, fontFamily: undefined, formatting: "off" });
		const style = host.style;
		expect(style.fontFamily).toBe("");
		for (const name of [
			"--reader-font-weight",
			"--reader-word-spacing",
			"--reader-text-align",
			"--reader-hyphens",
		]) {
			expect(style.getPropertyValue(name), name).toBe("");
		}
		expect(host.dataset.formatting).toBe("off");
	});
});
