import type { ReaderTheme } from "@lesefluss/core";

export type ThemeId = ReaderTheme;

export type ThemeDefinition = {
	id: ThemeId;
	label: string;
	mode: "light" | "dark";
	/**
	 * Put on <html> and <body>. Sepia's class is not its id: Tailwind's `sepia`
	 * utility is a filter that would tone the whole page. High contrast carries
	 * `dark` too, so every dark: variant, body.dark rule and chart branch applies.
	 */
	classes: readonly string[];
	/** The page background, for whatever paints before the CSS or outside it. */
	background: string;
	/** Tailwind classes of the picker swatch, the theme's own colours whatever theme is active. */
	swatch: string;
};

/**
 * Every theme, light to dark (the order a reader scans for "lighter" or "darker").
 * Pure data: vite.config.ts and the desktop main process import it too.
 */
export const THEME_REGISTRY: readonly ThemeDefinition[] = [
	{
		id: "light",
		label: "Light",
		mode: "light",
		classes: ["light"],
		background: "#fdfcfb",
		swatch: "bg-white text-zinc-900 border-zinc-200",
	},
	{
		id: "sepia",
		label: "Sepia",
		mode: "light",
		classes: ["theme-sepia"],
		background: "#c4b081",
		swatch: "bg-[#c4b081] text-[#3a2e1e] border-[#8a7760]",
	},
	{
		id: "dark",
		label: "Dark",
		mode: "dark",
		classes: ["dark"],
		background: "#0c0d0e",
		swatch: "bg-zinc-900 text-zinc-100 border-zinc-700",
	},
	{
		id: "high-contrast",
		label: "High contrast",
		mode: "dark",
		classes: ["dark", "high-contrast"],
		background: "#000000",
		swatch: "bg-black text-white border-[#ffd60a]",
	},
];

/** E-ink mode paints over any theme in black on white. */
export const EINK_BACKGROUND = "#ffffff";

/** What a mode shows when nothing else is chosen; also an unknown theme's stand-in. */
export const DEFAULT_THEME_BY_MODE = { light: "light", dark: "dark" } as const satisfies Record<
	ThemeDefinition["mode"],
	ThemeId
>;

export function themeDefinition(id: ThemeId): ThemeDefinition {
	const found = THEME_REGISTRY.find((t) => t.id === id);
	if (!found) throw new Error(`theme registry: no theme ${id}`);
	return found;
}

/** What boot/theme.js needs per theme, written into it at build time. */
export type BootThemes = {
	themes: Record<string, { classes: readonly string[]; background: string }>;
	fallback: ThemeId;
	einkBackground: string;
};

export function bootThemes(): BootThemes {
	return {
		themes: Object.fromEntries(
			THEME_REGISTRY.map((t) => [t.id, { classes: t.classes, background: t.background }]),
		),
		fallback: DEFAULT_THEME_BY_MODE.dark,
		einkBackground: EINK_BACKGROUND,
	};
}

/**
 * The backgrounds index.html paints before any stylesheet loads, so the WebView
 * shows the saved theme's colour instead of a white flash.
 */
export function bootThemeCss(): string {
	// One class per rule, as low as html.engine-unsupported's, so the engine notice still paints white.
	const rule = (classes: readonly string[], background: string) => {
		const cls = classes[classes.length - 1];
		return `html.${cls}, body.${cls} { background: ${background}; }`;
	};
	return [
		`html, body { background: ${themeDefinition(DEFAULT_THEME_BY_MODE.light).background}; }`,
		...THEME_REGISTRY.map((t) => rule(t.classes, t.background)),
		rule(["eink"], EINK_BACKGROUND),
	].join("\n");
}

export const BOOT_THEME_CSS_PLACEHOLDER = "/* %THEME_BACKGROUNDS% */";

export function withBootThemeCss(html: string): string {
	if (!html.includes(BOOT_THEME_CSS_PLACEHOLDER)) {
		throw new Error(`index.html lost ${BOOT_THEME_CSS_PLACEHOLDER}`);
	}
	return html.replace(BOOT_THEME_CSS_PLACEHOLDER, bootThemeCss());
}

/** The placeholder in boot/theme.js that the build replaces with bootThemes(). */
export const BOOT_THEMES_PLACEHOLDER = "__BOOT_THEMES__";

export function withBootThemes(script: string): string {
	if (!script.includes(BOOT_THEMES_PLACEHOLDER)) {
		throw new Error(`boot/theme.js lost ${BOOT_THEMES_PLACEHOLDER}`);
	}
	return script.replace(BOOT_THEMES_PLACEHOLDER, JSON.stringify(bootThemes()));
}
