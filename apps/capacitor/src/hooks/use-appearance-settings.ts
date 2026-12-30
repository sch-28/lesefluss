import {
	DEFAULT_SETTINGS,
	PAGE_TURN_STYLES,
	type PageTurnStyle,
	type PaginationStyle,
	READER_COLUMNS,
	READER_TEXT_WIDTHS,
	type ReaderColumns,
	type ReaderTextWidth,
	SETTING_CONSTRAINTS,
} from "@lesefluss/core";
import { usePrefersReducedMotion } from "@lesefluss/ui/use-prefers-reduced-motion";
import type React from "react";
import { useTheme } from "../contexts/theme-context";
import { queryHooks } from "../services/db/hooks";
import { useCustomFonts } from "../services/db/hooks/use-custom-fonts";
import type { Settings } from "../services/db/schema";
import { isCustomFontId, registeredCustomFont } from "../theme/custom-fonts";
import { FONT_FAMILIES, type FontFamily } from "../theme/reader-fonts";

export { FONT_FAMILIES };

const fontFamilyOf = (family: string) =>
	FONT_FAMILIES.find((f) => f.value === family) ?? registeredCustomFont(family);

/** CSS font-family for the reader's `readerFontFamily` setting; undefined = inherit app sans. */
export const readerFontStack = (family: string) => fontFamilyOf(family)?.stack;

/** The bundled face behind a reader font, or undefined for a system one. */
export const readerFontFace = (family: string) => fontFamilyOf(family)?.face;

/**
 * A font synced from a newer app version that this build doesn't know reads
 * as the default, so the reader and the pickers agree on what is shown.
 */
export function readerFontFamilyFor(raw: string | undefined): string {
	return (raw && fontFamilyOf(raw)?.value) ?? DEFAULT_SETTINGS.READER_FONT_FAMILY;
}

/**
 * The font the reader shows: an added font while this device has it, else the
 * built-in pick. Null while the added fonts are still loading, so a book never
 * lays out in the built-in font first and then reflows.
 */
export function readerFontFor(
	settings: Pick<Settings, "readerFontFamily" | "readerCustomFont"> | undefined,
	customFonts: readonly FontFamily[] | undefined,
): string | null {
	const custom = settings?.readerCustomFont;
	if (custom) {
		if (!customFonts) return null;
		if (customFonts.some((f) => f.value === custom)) return custom;
	}
	return readerFontFamilyFor(settings?.readerFontFamily);
}

/** The settings a font pick writes; null when it changes nothing. */
export function fontPickPatch(
	value: string,
	settings: Pick<Settings, "readerFontFamily" | "readerCustomFont"> | undefined,
): Partial<Pick<Settings, "readerFontFamily" | "readerCustomFont">> | null {
	const custom = settings?.readerCustomFont ?? null;
	if (isCustomFontId(value)) return value === custom ? null : { readerCustomFont: value };
	// The added font is device-only: only a built-in pick reaches the other devices.
	if (value !== settings?.readerFontFamily)
		return { readerFontFamily: value, ...(custom && { readerCustomFont: null }) };
	return custom ? { readerCustomFont: null } : null;
}

/** `readerFontFor` from the settings row; a list that fails to load counts as no added fonts. */
export function useReaderFont(
	settings: Pick<Settings, "readerFontFamily" | "readerCustomFont"> | undefined,
): string | null {
	const fonts = useCustomFonts(!!settings?.readerCustomFont);
	return readerFontFor(settings, fonts.isError ? [] : fonts.data);
}

const clamp = (val: number, min: number, max: number) => Math.min(max, Math.max(min, val));

/** Round to one decimal place to avoid floating-point drift in step arithmetic. */
export const round1 = (n: number) => Math.round(n * 10) / 10;
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** One stepper press: the value moved by `delta`, rounded, kept in range. */
export function stepSetting(
	value: number,
	delta: number,
	range: { min: number; max: number },
	round: (n: number) => number,
): number {
	return clamp(round(value + delta), range.min, range.max);
}

/**
 * A stored value moved onto its stepper's grid (counted from `min`) and into
 * range, so an off-grid value from sync or an older build steps the same way
 * in the popover and in Settings.
 */
export function snapSetting(
	value: number,
	range: { min: number; max: number; step: number },
	round: (n: number) => number,
): number {
	return stepSetting(
		range.min + Math.round((value - range.min) / range.step) * range.step,
		0,
		range,
		round,
	);
}

/** Letter, word and paragraph spacing, in em of the reader's font size. */
export type TextSpacing = { letter: number; word: number; paragraph: number };

export const DEFAULT_TEXT_SPACING: TextSpacing = {
	letter: DEFAULT_SETTINGS.READER_LETTER_SPACING,
	word: DEFAULT_SETTINGS.READER_WORD_SPACING,
	paragraph: DEFAULT_SETTINGS.READER_PARAGRAPH_SPACING,
};

/**
 * The spacing the reader renders, rounded and kept in range: the steppers'
 * comparisons, the layout keys and the CSS all see the same values, whatever
 * float a sync or an older build stored.
 */
export function textSpacingFor(
	settings:
		| Partial<
				Pick<Settings, "readerLetterSpacing" | "readerWordSpacing" | "readerParagraphSpacing">
		  >
		| undefined,
): TextSpacing {
	const { READER_LETTER_SPACING, READER_WORD_SPACING, READER_PARAGRAPH_SPACING } =
		SETTING_CONSTRAINTS;
	return {
		letter: snapSetting(
			settings?.readerLetterSpacing ?? DEFAULT_TEXT_SPACING.letter,
			READER_LETTER_SPACING,
			round2,
		),
		word: snapSetting(
			settings?.readerWordSpacing ?? DEFAULT_TEXT_SPACING.word,
			READER_WORD_SPACING,
			round2,
		),
		paragraph: snapSetting(
			settings?.readerParagraphSpacing ?? DEFAULT_TEXT_SPACING.paragraph,
			READER_PARAGRAPH_SPACING,
			round1,
		),
	};
}

export type SpacingPreset = "compact" | "normal" | "airy";

type SpacingValues = TextSpacing & { line: number };

/** Normal is the defaults; every value sits on its setting's step grid. */
export const SPACING_PRESETS: Record<SpacingPreset, SpacingValues> = {
	compact: { line: 1.5, letter: 0, word: 0, paragraph: 0.8 },
	normal: {
		line: DEFAULT_SETTINGS.READER_LINE_SPACING,
		letter: DEFAULT_TEXT_SPACING.letter,
		word: DEFAULT_TEXT_SPACING.word,
		paragraph: DEFAULT_TEXT_SPACING.paragraph,
	},
	airy: { line: 2.1, letter: 0.04, word: 0.08, paragraph: 1.4 },
};

/** The preset the current spacing matches, or null once any value was fine-tuned in Settings. */
export function spacingPresetOf(current: SpacingValues): SpacingPreset | null {
	for (const [name, preset] of Object.entries(SPACING_PRESETS) as [
		SpacingPreset,
		SpacingValues,
	][]) {
		if (
			preset.line === current.line &&
			preset.letter === current.letter &&
			preset.word === current.word &&
			preset.paragraph === current.paragraph
		) {
			return name;
		}
	}
	return null;
}

/** A spacing's value column: "Default" when it renders as without the setting. */
export function spacingLabel(value: number, fallback: number, format: (v: number) => string) {
	return value === fallback ? "Default" : format(value);
}

/**
 * The CSS variables `.reader-paragraph` reads. Set on the reader container, they
 * resolve in em at each paragraph; no added letter or word spacing sets nothing,
 * so the text renders exactly as without them.
 */
export function textSpacingVars(spacing: TextSpacing): React.CSSProperties {
	return {
		...(spacing.letter !== 0 && { "--reader-letter-spacing": `${spacing.letter}em` }),
		...(spacing.word !== 0 && { "--reader-word-spacing": `${spacing.word}em` }),
		"--reader-paragraph-spacing": `${spacing.paragraph}em`,
	} as React.CSSProperties;
}

// About 30 characters: below that, justify stretches the few gaps of a line into holes.
const JUSTIFY_MIN_LINE_EM = 16;

/** Justify only where a line holds enough words to spread the space; left otherwise. */
export function effectiveTextAlign(
	align: TextAlign,
	lineWidthPx: number,
	fontSizePx: number,
	letterSpacingEm: number,
): TextAlign {
	if (align !== "justify") return "left";
	return lineWidthPx / (fontSizePx * (1 + 2 * letterSpacingEm)) >= JUSTIFY_MIN_LINE_EM
		? "justify"
		: "left";
}

/** Whether text hyphenates: the user's switch, or until they touch it, whether it is justified. */
export function hyphenates(hyphenation: boolean | null | undefined, isJustified: boolean): boolean {
	return hyphenation ?? isJustified;
}

export function textAlignVars(
	align: TextAlign,
	hyphenation: boolean | null | undefined,
): React.CSSProperties {
	return {
		...(align === "justify" && { "--reader-text-align": "justify" }),
		...(hyphenates(hyphenation, align === "justify") && { "--reader-hyphens": "auto" }),
	} as React.CSSProperties;
}

/** Added spacing in em, shown as a share of the font size. */
export const percentOfFont = (em: number) => `${Math.round(em * 100)}%`;

/** Why the page animation control is off and disabled under OS reduce motion. */
export const PAGE_TURN_REDUCE_MOTION_HINT = "Off while system reduce motion is on";

/**
 * The reader layout in effect. E-ink mode forces page mode with instant turns,
 * and the OS reduce-motion setting forces instant turns; the stored values are
 * left alone (pagination syncs to other devices) and come back when the mode
 * or setting is turned off. `pageTurnAnimationOffBy` names what forces turns
 * instant, for the controls to say so.
 */
export function readerLayoutFor(
	settings: Pick<Settings, "paginationStyle" | "pageTurnAnimation"> | undefined,
	isEinkMode: boolean,
	isOsMotionReduced = false,
): {
	paginationStyle: PaginationStyle;
	pageTurnAnimation: boolean;
	pageTurnAnimationOffBy: "eink" | "reduce-motion" | null;
} {
	if (isEinkMode) {
		return { paginationStyle: "page", pageTurnAnimation: false, pageTurnAnimationOffBy: "eink" };
	}
	const paginationStyle = settings?.paginationStyle ?? DEFAULT_SETTINGS.PAGINATION_STYLE;
	if (isOsMotionReduced) {
		return { paginationStyle, pageTurnAnimation: false, pageTurnAnimationOffBy: "reduce-motion" };
	}
	return {
		paginationStyle,
		pageTurnAnimation: settings?.pageTurnAnimation ?? DEFAULT_SETTINGS.PAGE_TURN_ANIMATION,
		pageTurnAnimationOffBy: null,
	};
}

/** Narrows the stored column and width settings; an unknown value (a newer client's) reads as the default. */
export function readerColumnsFor(
	settings: Pick<Settings, "readerColumns" | "readerTextWidth"> | undefined,
): {
	columns: ReaderColumns;
	textWidth: ReaderTextWidth;
} {
	return {
		columns:
			READER_COLUMNS.find((c) => c === settings?.readerColumns) ?? DEFAULT_SETTINGS.READER_COLUMNS,
		textWidth:
			READER_TEXT_WIDTHS.find((w) => w === settings?.readerTextWidth) ??
			DEFAULT_SETTINGS.READER_TEXT_WIDTH,
	};
}

/** An unknown value (a newer client's) reads as the default. */
export function pageTurnStyleFor(value: string | null | undefined): PageTurnStyle {
	return PAGE_TURN_STYLES.find((s) => s === value) ?? DEFAULT_SETTINGS.PAGE_TURN_STYLE;
}

export type VolumeKeys = { enabled: boolean; invert: boolean };

/** Unset follows E-ink mode: e-readers have page buttons, phones use volume as volume. */
export function volumeKeysFor(
	settings: Pick<Settings, "volumeKeyPageTurn" | "volumeKeyInvert"> | undefined,
	isEinkMode: boolean,
): VolumeKeys {
	return {
		enabled: settings?.volumeKeyPageTurn ?? isEinkMode,
		invert: settings?.volumeKeyInvert ?? DEFAULT_SETTINGS.VOLUME_KEY_INVERT,
	};
}

export type TextAlign = "left" | "justify";

/** Narrows a stored value; anything unknown (a newer client's option) reads as left. */
export function textAlignFor(value: string | null | undefined): TextAlign {
	return value === "justify" ? "justify" : "left";
}

export type ReadingRulerSetting = { isOn: boolean; lines: number };

/** Narrows the stored ruler settings; a line count out of range (a newer client's) is clamped. */
export function readingRulerFor(
	settings: { readerRuler?: boolean | null; readerRulerLines?: number | null } | undefined,
): ReadingRulerSetting {
	const { min, max } = SETTING_CONSTRAINTS.READER_RULER_LINES;
	const lines = Math.round(settings?.readerRulerLines ?? DEFAULT_SETTINGS.READER_RULER_LINES);
	return {
		isOn: settings?.readerRuler ?? DEFAULT_SETTINGS.READER_RULER,
		lines: Number.isFinite(lines) ? Math.min(max, Math.max(min, lines)) : min,
	};
}

export function useAppearanceSettings() {
	const { data: settings } = queryHooks.useSettings();
	const { mutate } = queryHooks.useSaveSettings();

	const fontSize = settings?.readerFontSize ?? DEFAULT_SETTINGS.READER_FONT_SIZE;
	const appFontSize = settings?.appFontSize ?? DEFAULT_SETTINGS.APP_FONT_SIZE;
	const { data: customFonts = [] } = useCustomFonts();
	const fontFamily = readerFontFor(settings, customFonts) ?? readerFontFamilyFor(undefined);
	const fontChoices: FontFamily[] = [...FONT_FAMILIES, ...customFonts];
	const font = fontChoices.find((f) => f.value === fontFamily) ?? FONT_FAMILIES[0];
	const isBold = settings?.readerBold ?? DEFAULT_SETTINGS.READER_BOLD;
	const textAlign = textAlignFor(settings?.readerTextAlign);
	const hyphenation = settings?.readerHyphenation ?? null;
	const readingRuler = readingRulerFor(settings);
	const showReadingTime = settings?.showReadingTime ?? DEFAULT_SETTINGS.SHOW_READING_TIME;
	const showLiveWpm = settings?.showLiveWpm ?? DEFAULT_SETTINGS.SHOW_LIVE_WPM;
	// round1 applied on read so disabled comparisons are reliable despite floating-point drift
	const lineSpacing = round1(settings?.readerLineSpacing ?? DEFAULT_SETTINGS.READER_LINE_SPACING);
	const margin = settings?.readerMargin ?? DEFAULT_SETTINGS.READER_MARGIN;
	const {
		letter: letterSpacing,
		word: wordSpacing,
		paragraph: paragraphSpacing,
	} = textSpacingFor(settings);
	const showActiveWordUnderline =
		settings?.readerActiveWordUnderline ?? DEFAULT_SETTINGS.READER_ACTIVE_WORD_UNDERLINE;
	const showGlossaryUnderline =
		settings?.readerGlossaryUnderline ?? DEFAULT_SETTINGS.READER_GLOSSARY_UNDERLINE;
	const { isEinkMode } = useTheme();
	// Covers e-ink too, which readerLayoutFor checks first.
	const isMotionReduced = usePrefersReducedMotion();
	const { paginationStyle, pageTurnAnimation, pageTurnAnimationOffBy } = readerLayoutFor(
		settings,
		isEinkMode,
		isMotionReduced,
	);
	const volumeKeys = volumeKeysFor(settings, isEinkMode);
	const pageTurnStyle = pageTurnStyleFor(settings?.pageTurnStyle);
	const { columns, textWidth } = readerColumnsFor(settings);

	const adjustFontSize = (delta: number) => {
		mutate({
			readerFontSize: clamp(
				fontSize + delta,
				SETTING_CONSTRAINTS.READER_FONT_SIZE.min,
				SETTING_CONSTRAINTS.READER_FONT_SIZE.max,
			),
		});
	};

	const adjustAppFontSize = (delta: number) => {
		mutate({
			appFontSize: clamp(
				appFontSize + delta,
				SETTING_CONSTRAINTS.APP_FONT_SIZE.min,
				SETTING_CONSTRAINTS.APP_FONT_SIZE.max,
			),
		});
	};

	const adjustLineSpacing = (delta: number) => {
		mutate({
			readerLineSpacing: stepSetting(
				lineSpacing,
				delta,
				SETTING_CONSTRAINTS.READER_LINE_SPACING,
				round1,
			),
		});
	};

	const adjustMargin = (delta: number) => {
		mutate({
			readerMargin: clamp(
				margin + delta,
				SETTING_CONSTRAINTS.READER_MARGIN.min,
				SETTING_CONSTRAINTS.READER_MARGIN.max,
			),
		});
	};

	const adjustLetterSpacing = (delta: number) => {
		mutate({
			readerLetterSpacing: stepSetting(
				letterSpacing,
				delta,
				SETTING_CONSTRAINTS.READER_LETTER_SPACING,
				round2,
			),
		});
	};

	const adjustWordSpacing = (delta: number) => {
		mutate({
			readerWordSpacing: stepSetting(
				wordSpacing,
				delta,
				SETTING_CONSTRAINTS.READER_WORD_SPACING,
				round2,
			),
		});
	};

	const adjustParagraphSpacing = (delta: number) => {
		mutate({
			readerParagraphSpacing: stepSetting(
				paragraphSpacing,
				delta,
				SETTING_CONSTRAINTS.READER_PARAGRAPH_SPACING,
				round1,
			),
		});
	};

	// One save, so sync and the reflow see one change.
	const resetTextSpacing = () => {
		mutate({
			readerLetterSpacing: DEFAULT_TEXT_SPACING.letter,
			readerWordSpacing: DEFAULT_TEXT_SPACING.word,
			readerParagraphSpacing: DEFAULT_TEXT_SPACING.paragraph,
		});
	};

	// One save, so sync and the reflow see one change.
	const applySpacingPreset = (preset: SpacingPreset) => {
		const v = SPACING_PRESETS[preset];
		mutate({
			readerLineSpacing: v.line,
			readerLetterSpacing: v.letter,
			readerWordSpacing: v.word,
			readerParagraphSpacing: v.paragraph,
		});
	};

	const setFontFamily = (v: string) => {
		const patch = fontPickPatch(v, settings);
		if (patch) mutate(patch);
	};

	const setHyphenation = (v: boolean) => {
		mutate({ readerHyphenation: v });
	};

	const setBold = (v: boolean) => {
		mutate({ readerBold: v });
	};

	const setTextAlign = (v: TextAlign) => {
		mutate({ readerTextAlign: v });
	};

	const setReadingRuler = (v: boolean) => {
		mutate({ readerRuler: v });
	};

	const setReadingRulerLines = (v: number) => {
		mutate({ readerRulerLines: v });
	};

	const setPaginationStyle = (v: PaginationStyle) => {
		mutate({ paginationStyle: v });
	};

	const setShowReadingTime = (v: boolean) => {
		mutate({ showReadingTime: v });
	};

	const setShowLiveWpm = (v: boolean) => {
		mutate({ showLiveWpm: v });
	};

	const setShowActiveWordUnderline = (v: boolean) => {
		mutate({ readerActiveWordUnderline: v });
	};

	const setShowGlossaryUnderline = (v: boolean) => {
		mutate({ readerGlossaryUnderline: v });
	};

	const setPageTurnAnimation = (v: boolean) => {
		mutate({ pageTurnAnimation: v });
	};

	const setPageTurnStyle = (v: PageTurnStyle) => {
		if (v !== pageTurnStyle) mutate({ pageTurnStyle: v });
	};

	const setColumns = (v: ReaderColumns) => {
		if (v !== columns) mutate({ readerColumns: v });
	};

	const setTextWidth = (v: ReaderTextWidth) => {
		if (v !== textWidth) mutate({ readerTextWidth: v });
	};

	const setEinkMode = (v: boolean) => {
		mutate({ einkMode: v });
	};

	const setVolumeKeyPageTurn = (v: boolean) => {
		mutate({ volumeKeyPageTurn: v });
	};

	const setVolumeKeyInvert = (v: boolean) => {
		mutate({ volumeKeyInvert: v });
	};

	return {
		fontSize,
		appFontSize,
		fontFamily,
		font,
		fontChoices,
		isBold,
		textAlign,
		hyphenation,
		readingRuler,
		lineSpacing,
		margin,
		letterSpacing,
		wordSpacing,
		paragraphSpacing,
		paginationStyle,
		columns,
		textWidth,
		showReadingTime,
		showLiveWpm,
		showActiveWordUnderline,
		showGlossaryUnderline,
		pageTurnAnimation,
		pageTurnAnimationOffBy,
		pageTurnStyle,
		isMotionReduced,
		isEinkMode,
		volumeKeys,
		adjustFontSize,
		adjustAppFontSize,
		adjustLineSpacing,
		adjustMargin,
		adjustLetterSpacing,
		adjustWordSpacing,
		adjustParagraphSpacing,
		resetTextSpacing,
		applySpacingPreset,
		setFontFamily,
		setBold,
		setTextAlign,
		setHyphenation,
		setReadingRuler,
		setReadingRulerLines,
		setPaginationStyle,
		setShowReadingTime,
		setShowLiveWpm,
		setShowActiveWordUnderline,
		setShowGlossaryUnderline,
		setPageTurnStyle,
		setPageTurnAnimation,
		setColumns,
		setTextWidth,
		setEinkMode,
		setVolumeKeyPageTurn,
		setVolumeKeyInvert,
	};
}
