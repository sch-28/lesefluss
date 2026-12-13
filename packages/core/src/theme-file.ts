import { z } from "zod";
import { HEX_COLOR_REGEX, type ThemeSide } from "./settings";

/** A theme file is four colours and a name; anything near this size is not one. */
export const THEME_FILE_MAX_BYTES = 4096;
export const THEME_FILE_FORMAT = "lesefluss-theme";
export const THEME_FILE_VERSION = 1;
export const THEME_NAME_MAX = 40;
/** How many custom themes one user keeps. */
export const CUSTOM_THEME_LIMIT = 50;

export const CUSTOM_THEME_COLOR_KEYS = ["background", "foreground", "surface", "accent"] as const;
export type CustomThemeColorKey = (typeof CUSTOM_THEME_COLOR_KEYS)[number];
export type CustomThemeColors = Record<CustomThemeColorKey, string>;

const hexColor = z.string().regex(HEX_COLOR_REGEX);

/** Control and bidi-override characters never reach a label. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

export function cleanThemeName(raw: string): string {
	return raw.replace(UNSAFE_NAME_CHARS, "").replace(/\s+/g, " ").trim();
}

export const customThemeNameSchema = z
	.string()
	.transform(cleanThemeName)
	.pipe(z.string().min(1).max(THEME_NAME_MAX));

export const customThemeColorsSchema = z.strictObject({
	background: hexColor,
	foreground: hexColor,
	surface: hexColor,
	accent: hexColor,
});

export const themeSideSchema = z.enum(["light", "dark"]);

export const CUSTOM_THEME_ID_REGEX =
	/^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * A built-in id or a custom one. Built-ins are only checked for shape: a newer app's
 * built-in must reach an older one intact, which then shows its side's default.
 */
export const THEME_ID_REGEX = /^(?:[a-z0-9-]{1,64}|custom:[0-9a-f-]{36})$/;

/** The theme itself, as a file and as a synced row carry it. */
export const customThemeContentSchema = z.strictObject({
	name: customThemeNameSchema,
	mode: themeSideSchema,
	colors: customThemeColorsSchema,
});
export type CustomThemeContent = { name: string; mode: ThemeSide; colors: CustomThemeColors };

export const themeFileSchema = customThemeContentSchema.extend({
	format: z.literal(THEME_FILE_FORMAT),
	version: z.literal(THEME_FILE_VERSION),
});

export type ThemeFileError = "too-large" | "not-json" | "not-a-theme" | "newer-version" | "invalid";

export type ThemeFileResult =
	| { ok: true; theme: CustomThemeContent }
	| { ok: false; error: ThemeFileError };

/** Reads an untrusted theme file; a refused file says why and yields nothing. */
export function parseThemeFile(text: string): ThemeFileResult {
	if (new TextEncoder().encode(text).length > THEME_FILE_MAX_BYTES) {
		return { ok: false, error: "too-large" };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { ok: false, error: "not-json" };
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return { ok: false, error: "not-a-theme" };
	}
	const format = (raw as Record<string, unknown>).format;
	if (format !== THEME_FILE_FORMAT) return { ok: false, error: "not-a-theme" };
	const version = (raw as Record<string, unknown>).version;
	if (typeof version === "number" && version > THEME_FILE_VERSION) {
		return { ok: false, error: "newer-version" };
	}
	const parsed = themeFileSchema.safeParse(raw);
	if (!parsed.success) return { ok: false, error: "invalid" };
	const { name, mode, colors } = parsed.data;
	return { ok: true, theme: { name, mode, colors: normaliseColors(colors) } };
}

export function serializeThemeFile(theme: CustomThemeContent): string {
	const file = {
		format: THEME_FILE_FORMAT,
		version: THEME_FILE_VERSION,
		name: theme.name,
		mode: theme.mode,
		colors: normaliseColors(theme.colors),
	};
	return `${JSON.stringify(file, null, "\t")}\n`;
}

export function themeFileName(name: string): string {
	const slug = cleanThemeName(name)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, THEME_NAME_MAX);
	return `${slug || "theme"}.lesefluss-theme.json`;
}

function normaliseColors(colors: CustomThemeColors): CustomThemeColors {
	return {
		background: colors.background.toLowerCase(),
		foreground: colors.foreground.toLowerCase(),
		surface: colors.surface.toLowerCase(),
		accent: colors.accent.toLowerCase(),
	};
}
