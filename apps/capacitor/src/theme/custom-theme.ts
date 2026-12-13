import {
	type CustomThemeColors,
	type CustomThemeContent,
	THEME_NAME_MAX,
	type ThemeSide,
} from "@lesefluss/core";
import { betterOn, contrastRatio, mix, withAlpha, withContrast } from "./color";

/** Custom theme ids share the settings' theme columns with built-in ids; the prefix keeps them apart. */
export const CUSTOM_THEME_ID_PREFIX = "custom:";

export function isCustomThemeId(id: string): boolean {
	return id.startsWith(CUSTOM_THEME_ID_PREFIX);
}

export function newCustomThemeId(): string {
	return `${CUSTOM_THEME_ID_PREFIX}${crypto.randomUUID()}`;
}

/** A theme the user made or imported, as the app holds it. */
export type CustomTheme = CustomThemeContent & { id: string };

/** Below this, text on its background is hard to read: the user is warned, never stopped. */
export const HARD_TO_READ_RATIO = 3;
/** WCAG AA for body text; derived text colours are nudged to reach it. */
const TEXT_RATIO = 4.5;

/** A new theme starts as a copy of its side's default theme. */
export const DEFAULT_CUSTOM_COLORS: Record<ThemeSide, CustomThemeColors> = {
	light: {
		background: "#fdfcfb", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
		foreground: "#18181b", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
		surface: "#ffffff", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
		accent: "#c94b2a", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
	},
	dark: {
		background: "#0c0d0e", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
		foreground: "#ece7e5", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
		surface: "#1c1a19", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
		accent: "#d4673f", // ui-rules-allow: hex-colour -- the default theme's colours seed the editor
	},
};

/** Each side's status colours, before they are nudged to read on the theme's background. */
const STATUS_COLORS: Record<ThemeSide, Record<string, string>> = {
	light: {
		warning: "#b45309", // ui-rules-allow: hex-colour -- status colours of the default light theme
		info: "#0369a1", // ui-rules-allow: hex-colour -- status colours of the default light theme
		"goal-pending": "#b23c1c", // ui-rules-allow: hex-colour -- status colours of the default light theme
		"goal-met": "#047857", // ui-rules-allow: hex-colour -- status colours of the default light theme
		destructive: "#b3261e", // ui-rules-allow: hex-colour -- status colours of the default light theme
	},
	dark: {
		warning: "#fbbf24", // ui-rules-allow: hex-colour -- status colours of the default dark theme
		info: "#7dd3fc", // ui-rules-allow: hex-colour -- status colours of the default dark theme
		"goal-pending": "#f0866a", // ui-rules-allow: hex-colour -- status colours of the default dark theme
		"goal-met": "#34d399", // ui-rules-allow: hex-colour -- status colours of the default dark theme
		destructive: "#ff8a80", // ui-rules-allow: hex-colour -- status colours of the default dark theme
	},
};

/**
 * Every token a built-in theme block in themes.css sets, worked out from four colours.
 * Keys are CSS custom property names.
 */
export function deriveThemeTokens(
	mode: ThemeSide,
	colors: CustomThemeColors,
): Record<string, string> {
	const { background: bg, foreground: fg, surface, accent } = colors;
	const dark = mode === "dark";
	const muted = mix(bg, fg, dark ? 0.12 : 0.07);
	const border = mix(bg, fg, dark ? 0.22 : 0.15);
	const mutedForeground = withContrast(mix(fg, bg, 0.35), muted, TEXT_RATIO);
	const onAccent = betterOn(accent, bg, fg);
	const sidebar = mix(bg, surface, 0.5);
	const sidebarAccent = mix(bg, fg, dark ? 0.16 : 0.1);
	const status = Object.fromEntries(
		Object.entries(STATUS_COLORS[mode]).map(([name, color]) => [
			name,
			withContrast(color, bg, TEXT_RATIO),
		]),
	);
	const tokens: Record<string, string> = {
		background: bg,
		foreground: fg,
		card: surface,
		"card-foreground": fg,
		popover: surface,
		"popover-foreground": fg,
		primary: accent,
		"primary-foreground": onAccent,
		secondary: muted,
		"secondary-foreground": fg,
		muted,
		"muted-foreground": mutedForeground,
		accent: muted,
		"accent-foreground": fg,
		destructive: status.destructive,
		"destructive-foreground": betterOn(status.destructive, bg, fg),
		border,
		input: border,
		ring: mutedForeground,
		"chart-1": accent,
		sidebar,
		"sidebar-foreground": fg,
		"sidebar-primary": accent,
		"sidebar-primary-foreground": onAccent,
		"sidebar-accent": sidebarAccent,
		"sidebar-accent-foreground": fg,
		"sidebar-border": border,
		"sidebar-ring": mutedForeground,
		warning: status.warning,
		info: status.info,
		"goal-pending": status["goal-pending"],
		"goal-met": status["goal-met"],
		"goal-track": border,
		"toast-ok": status["goal-met"],
		"toast-warn": status.warning,
		"reading-text": fg,
		"reading-heading": fg,
		"reading-muted": withContrast(mix(fg, bg, 0.3), bg, TEXT_RATIO),
		"progress-track": border,
		"progress-fill": mix(fg, bg, 0.15),
		shimmer: muted,
		"shimmer-shine": mix(muted, bg, 0.5),
		mark: withAlpha(accent, dark ? 0.35 : 0.25),
	};
	return Object.fromEntries(Object.entries(tokens).map(([name, value]) => [`--${name}`, value]));
}

export type ContrastCheck = {
	id: "text" | "surface" | "accent" | "button";
	label: string;
	ratio: number;
	/** The ratio this pair should reach; below it the editor says the pair is hard to see. */
	aim: number;
};

export function contrastChecks(colors: CustomThemeColors): ContrastCheck[] {
	const { background: bg, foreground: fg, surface, accent } = colors;
	return [
		{ id: "text", label: "Text", ratio: contrastRatio(fg, bg), aim: TEXT_RATIO },
		{ id: "surface", label: "Text on cards", ratio: contrastRatio(fg, surface), aim: TEXT_RATIO },
		{ id: "accent", label: "Accent", ratio: contrastRatio(accent, bg), aim: HARD_TO_READ_RATIO },
		{
			id: "button",
			label: "Button text",
			ratio: contrastRatio(betterOn(accent, bg, fg), accent),
			aim: HARD_TO_READ_RATIO,
		},
	];
}

/** Text below 3:1 on the page or on a card: saved or imported only after a warning. */
export function isHardToRead(colors: CustomThemeColors): boolean {
	return (
		contrastRatio(colors.foreground, colors.background) < HARD_TO_READ_RATIO ||
		contrastRatio(colors.foreground, colors.surface) < HARD_TO_READ_RATIO
	);
}

/** "Name", or "Name (2)", "Name (3)"… when a theme already has that name. */
export function uniqueThemeName(name: string, taken: readonly string[]): string {
	const names = new Set(taken.map((n) => n.toLowerCase()));
	if (!names.has(name.toLowerCase())) return name;
	for (let n = 2; ; n++) {
		const suffix = ` (${n})`;
		const candidate = `${name.slice(0, THEME_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
		if (!names.has(candidate.toLowerCase())) return candidate;
	}
}
