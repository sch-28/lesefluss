import { SETTING_CONSTRAINTS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { registerCustomFont, unregisterCustomFont } from "../../theme/custom-fonts";
import type { FontFamily } from "../../theme/reader-fonts";
import {
	DEFAULT_TEXT_SPACING,
	effectiveTextAlign,
	fontPickPatch,
	hyphenates,
	pageTurnStyleFor,
	percentOfFont,
	readerColumnsFor,
	readerFontFamilyFor,
	readerFontFor,
	readerFontStack,
	readerLayoutFor,
	readingRulerFor,
	round2,
	SPACING_PRESETS,
	spacingLabel,
	spacingPresetOf,
	stepSetting,
	textAlignFor,
	textAlignVars,
	textSpacingFor,
	textSpacingVars,
} from "../use-appearance-settings";

const defaultSpacing = DEFAULT_TEXT_SPACING;

describe("textSpacingVars", () => {
	it("sets no letter or word spacing by default, and today's paragraph gap", () => {
		expect(textSpacingVars(defaultSpacing)).toEqual({ "--reader-paragraph-spacing": "1.1em" });
	});

	it("sets each spacing in em", () => {
		expect(textSpacingVars({ letter: 0.04, word: 0.15, paragraph: 2 })).toEqual({
			"--reader-letter-spacing": "0.04em",
			"--reader-word-spacing": "0.15em",
			"--reader-paragraph-spacing": "2em",
		});
	});
});

describe("textSpacingFor", () => {
	it("reads unset spacing as today's rendering", () => {
		expect(textSpacingFor(undefined)).toEqual(defaultSpacing);
		expect(textSpacingFor({})).toEqual(defaultSpacing);
	});

	it("moves an off-grid value onto the steppers' grid", () => {
		expect(
			textSpacingFor({ readerLetterSpacing: 0.06, readerParagraphSpacing: 1.2 }),
		).toMatchObject({
			letter: 0.08,
			paragraph: 1.1,
		});
	});

	it("rounds a stored float and keeps it in range", () => {
		expect(
			textSpacingFor({
				readerLetterSpacing: 0.12000000000000001,
				readerWordSpacing: 9,
				readerParagraphSpacing: 0.1,
			}),
		).toEqual({
			letter: 0.12,
			word: SETTING_CONSTRAINTS.READER_WORD_SPACING.max,
			paragraph: SETTING_CONSTRAINTS.READER_PARAGRAPH_SPACING.min,
		});
	});
});

describe("spacing presets", () => {
	it("keeps every preset value in range and on its step grid", () => {
		const {
			READER_LINE_SPACING,
			READER_LETTER_SPACING,
			READER_WORD_SPACING,
			READER_PARAGRAPH_SPACING,
		} = SETTING_CONSTRAINTS;
		const onGrid = (v: number, c: { min: number; max: number; step: number }) => {
			const steps = (v - c.min) / c.step;
			return v >= c.min && v <= c.max && Math.abs(steps - Math.round(steps)) < 1e-9;
		};
		for (const p of Object.values(SPACING_PRESETS)) {
			expect(onGrid(p.line, READER_LINE_SPACING)).toBe(true);
			expect(onGrid(p.letter, READER_LETTER_SPACING)).toBe(true);
			expect(onGrid(p.word, READER_WORD_SPACING)).toBe(true);
			expect(onGrid(p.paragraph, READER_PARAGRAPH_SPACING)).toBe(true);
		}
	});

	it("reads the defaults as Normal and fine-tuned values as no preset", () => {
		expect(spacingPresetOf(SPACING_PRESETS.normal)).toBe("normal");
		expect(spacingPresetOf({ ...defaultSpacing, line: 1.5, paragraph: 0.8 })).toBe("compact");
		expect(spacingPresetOf({ ...SPACING_PRESETS.airy, word: 0 })).toBeNull();
	});

	it("matches what textSpacingFor reads back after a preset is saved", () => {
		for (const p of Object.values(SPACING_PRESETS)) {
			const read = textSpacingFor({
				readerLetterSpacing: p.letter,
				readerWordSpacing: p.word,
				readerParagraphSpacing: p.paragraph,
			});
			expect(spacingPresetOf({ ...read, line: p.line })).not.toBeNull();
		}
	});
});

describe("spacingLabel", () => {
	it("says Default for the value that renders as without the setting", () => {
		expect(spacingLabel(0, 0, percentOfFont)).toBe("Default");
		expect(spacingLabel(0.08, 0, percentOfFont)).toBe("8%");
	});
});

describe("stepSetting", () => {
	const letter = SETTING_CONSTRAINTS.READER_LETTER_SPACING;

	it("steps without floating-point drift", () => {
		let value = 0;
		for (let i = 0; i < 3; i++) value = stepSetting(value, letter.step, letter, round2);
		expect(value).toBe(0.12);
	});

	it("stays inside the range", () => {
		expect(stepSetting(letter.max, letter.step, letter, round2)).toBe(letter.max);
		expect(stepSetting(letter.min, -letter.step, letter, round2)).toBe(letter.min);
	});
});

describe("percentOfFont", () => {
	it("shows added em as a share of the font size", () => {
		expect(percentOfFont(0.06)).toBe("6%");
		expect(percentOfFont(0)).toBe("0%");
	});
});

describe("readerFontFamilyFor", () => {
	it("reads a font from a newer app version as Sans", () => {
		expect(readerFontFamilyFor("comic-neue")).toBe("sans");
		expect(readerFontStack("comic-neue")).toBeUndefined();
	});

	it.each(["serif", "atkinson", "opendyslexic", "literata"])("keeps the known font %s", (font) => {
		expect(readerFontFamilyFor(font)).toBe(font);
	});

	it("sets the bundled fonts by their face, with a fallback of the same kind", () => {
		expect(readerFontStack("atkinson")).toBe("'Atkinson Hyperlegible', sans-serif");
		expect(readerFontStack("opendyslexic")).toBe("OpenDyslexic, sans-serif");
		expect(readerFontStack("literata")).toMatch(/^Literata, Georgia/);
		expect(readerFontStack("sans")).toBeUndefined();
	});
});

describe("textAlignFor", () => {
	it("reads unset or unknown alignment as left", () => {
		expect(textAlignFor(undefined)).toBe("left");
		expect(textAlignFor("center")).toBe("left");
		expect(textAlignFor("justify")).toBe("justify");
	});
});

describe("textAlignVars", () => {
	it("hyphenates justified text and leaves left text whole while the switch was never set", () => {
		expect(textAlignVars("left", null)).toEqual({});
		expect(textAlignVars("justify", null)).toEqual({
			"--reader-text-align": "justify",
			"--reader-hyphens": "auto",
		});
	});

	it("follows the switch once set, whatever the alignment", () => {
		expect(textAlignVars("left", true)).toEqual({ "--reader-hyphens": "auto" });
		expect(textAlignVars("justify", false)).toEqual({ "--reader-text-align": "justify" });
	});
});

describe("hyphenates", () => {
	it("follows Justify until the user sets the switch", () => {
		expect(hyphenates(null, true)).toBe(true);
		expect(hyphenates(undefined, false)).toBe(false);
		expect(hyphenates(false, true)).toBe(false);
		expect(hyphenates(true, false)).toBe(true);
	});
});

describe("readerFontFor", () => {
	const added = [{ value: "font:abc", label: "Added", stack: '"x", sans-serif' }] as FontFamily[];

	it("shows an added font while it is on this device", () => {
		expect(
			readerFontFor({ readerFontFamily: "literata", readerCustomFont: "font:abc" }, added),
		).toBe("font:abc");
	});

	it("falls back to the synced built-in font when the added one is gone", () => {
		expect(
			readerFontFor({ readerFontFamily: "literata", readerCustomFont: "font:gone" }, added),
		).toBe("literata");
		expect(readerFontFor({ readerFontFamily: "literata", readerCustomFont: "font:abc" }, [])).toBe(
			"literata",
		);
	});

	it("waits for the font list only when an added font is chosen", () => {
		expect(
			readerFontFor({ readerFontFamily: "literata", readerCustomFont: "font:abc" }, undefined),
		).toBeNull();
		expect(readerFontFor({ readerFontFamily: "literata", readerCustomFont: null }, undefined)).toBe(
			"literata",
		);
	});
});

describe("effectiveTextAlign", () => {
	it("justifies a line of 16em or more", () => {
		expect(effectiveTextAlign("justify", 320, 20, 0)).toBe("justify");
		expect(effectiveTextAlign("justify", 319, 20, 0)).toBe("left");
	});

	it("counts letter spacing as wider type", () => {
		expect(effectiveTextAlign("justify", 320, 20, 0.1)).toBe("left");
		expect(effectiveTextAlign("justify", 384, 20, 0.1)).toBe("justify");
	});

	it("never justifies a left-aligned setting", () => {
		expect(effectiveTextAlign("left", 2000, 16, 0)).toBe("left");
	});
});

describe("readerLayoutFor", () => {
	const stored = { paginationStyle: "page", pageTurnAnimation: true } as const;

	it("keeps the stored animation when nothing forces turns instant", () => {
		expect(readerLayoutFor(stored, false, false)).toEqual({
			paginationStyle: "page",
			pageTurnAnimation: true,
			pageTurnAnimationOffBy: null,
		});
	});

	it("turns the animation off under OS reduce motion and says why", () => {
		expect(readerLayoutFor(stored, false, true)).toEqual({
			paginationStyle: "page",
			pageTurnAnimation: false,
			pageTurnAnimationOffBy: "reduce-motion",
		});
	});

	it("lets e-ink mode win, forcing page mode as well", () => {
		expect(readerLayoutFor({ ...stored, paginationStyle: "scroll" }, true, true)).toEqual({
			paginationStyle: "page",
			pageTurnAnimation: false,
			pageTurnAnimationOffBy: "eink",
		});
	});
});

describe("readingRulerFor", () => {
	it("is off with one line by default", () => {
		expect(readingRulerFor(undefined)).toEqual({ isOn: false, lines: 1 });
	});

	it("keeps the line count while the ruler is off", () => {
		expect(readingRulerFor({ readerRuler: false, readerRulerLines: 3 })).toEqual({
			isOn: false,
			lines: 3,
		});
	});

	it("clamps a line count outside 1-3", () => {
		expect(readingRulerFor({ readerRuler: true, readerRulerLines: 7 }).lines).toBe(3);
		expect(readingRulerFor({ readerRuler: true, readerRulerLines: 0 }).lines).toBe(1);
	});
});

describe("readerColumnsFor", () => {
	it("is Auto columns at Medium width by default", () => {
		expect(readerColumnsFor(undefined)).toEqual({ columns: "auto", textWidth: "medium" });
	});

	it("reads stored values and a value from a newer app version as the default", () => {
		expect(readerColumnsFor({ readerColumns: "2", readerTextWidth: "full" })).toEqual({
			columns: "2",
			textWidth: "full",
		});
		expect(readerColumnsFor({ readerColumns: "5", readerTextWidth: "huge" } as never)).toEqual({
			columns: "auto",
			textWidth: "medium",
		});
	});
});

describe("pageTurnStyleFor", () => {
	it("reads slide by default and for a value it does not know", () => {
		expect(pageTurnStyleFor(undefined)).toBe("slide");
		expect(pageTurnStyleFor("curl")).toBe("slide");
		expect(pageTurnStyleFor("page")).toBe("page");
		expect(pageTurnStyleFor("cover"), "an older build's name for Page").toBe("slide");
	});
});

describe("fontPickPatch", () => {
	const onBuiltIn = { readerFontFamily: "literata", readerCustomFont: null };
	const onAdded = { readerFontFamily: "literata", readerCustomFont: "font:abc" };

	it("keeps an added font on this device, never in the synced built-in pick", () => {
		expect(fontPickPatch("font:abc", onBuiltIn)).toEqual({ readerCustomFont: "font:abc" });
		expect(fontPickPatch("font:abc", onAdded)).toBeNull();
	});

	it("drops the added font when a built-in one is picked", () => {
		expect(fontPickPatch("serif", onAdded)).toEqual({
			readerFontFamily: "serif",
			readerCustomFont: null,
		});
		expect(fontPickPatch("literata", onAdded)).toEqual({ readerCustomFont: null });
		expect(fontPickPatch("serif", onBuiltIn)).toEqual({ readerFontFamily: "serif" });
		expect(fontPickPatch("literata", onBuiltIn)).toBeNull();
	});
});

describe("an added font in the reader", () => {
	it("lays text out in its own face while registered, and in the app sans once removed", () => {
		const id = "font:0123456789abcdef";
		registerCustomFont({ id, name: "Mine", format: "ttf" }, new ArrayBuffer(16));
		expect(readerFontStack(id)).toBe('"LF Custom 0123456789ab", sans-serif');
		unregisterCustomFont(id);
		expect(readerFontStack(id)).toBeUndefined();
	});
});

describe("reader text size", () => {
	it("steps up to 40 px for low vision and no further", () => {
		const size = SETTING_CONSTRAINTS.READER_FONT_SIZE;
		expect(size.max).toBe(40);
		expect(stepSetting(39, 1, size, (n) => n)).toBe(40);
		expect(stepSetting(40, 1, size, (n) => n)).toBe(40);
	});
});
