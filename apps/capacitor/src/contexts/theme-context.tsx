import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { DEFAULT_SETTINGS, type ThemeMode, type ThemeSide } from "@lesefluss/core";
import { EINK_CLASS } from "@lesefluss/ui/use-prefers-reduced-motion";
import { MotionConfig } from "framer-motion";
import type React from "react";
import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from "react";
import { queryHooks } from "../services/db/hooks";
import { getDesktopBridge } from "../services/desktop";
import {
	DEFAULT_THEME_BY_MODE,
	EINK_BACKGROUND,
	legacyThemeFor,
	THEME_REGISTRY,
	type ThemeId,
	themeDefinition,
} from "../theme/registry";
import { log } from "../utils/log";

export type AppTheme = ThemeId;

const THEME_CACHE_KEY = "app-theme";
const THEME_MODE_CACHE_KEY = "app-theme-mode";
const THEME_LIGHT_CACHE_KEY = "app-theme-light";
const THEME_DARK_CACHE_KEY = "app-theme-dark";
const EINK_CACHE_KEY = "app-eink";
const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

export function isAppTheme(raw: string | undefined): raw is AppTheme {
	return THEME_REGISTRY.some((t) => t.id === raw);
}

export function isDarkTheme(theme: AppTheme): boolean {
	return themeDefinition(theme).mode === "dark";
}

/**
 * Focal-letter presets under 7:1 on high contrast's black (red 5.3, blue 6.3),
 * lightened there only; the synced setting keeps the user's pick.
 */
const HIGH_CONTRAST_FOCAL: Record<string, string> = {
	// ui-rules-allow: hex-colour -- the user's focal letter presets
	"#ff0000": "#ff6b6b",
	// ui-rules-allow: hex-colour -- the user's focal letter presets
	"#448aff": "#82b1ff",
};

export function focalLetterColorFor(color: string, theme: AppTheme): string {
	return theme === "high-contrast" ? (HIGH_CONTRAST_FOCAL[color.toLowerCase()] ?? color) : color;
}

/** The classes a theme puts on <html> and <body>; boot/theme.js sets the same before first paint. */
export function themeClasses(theme: AppTheme): readonly string[] {
	return themeDefinition(theme).classes;
}

/** Every class a theme can set, plus the bare `sepia` an older build left behind. */
const ALL_THEME_CLASSES = [...new Set(THEME_REGISTRY.flatMap((t) => [t.id, ...t.classes]))];

export function themeModeFor(raw: string | undefined): ThemeMode {
	return raw === "system" ? "system" : "manual";
}

export function themeSideFor(raw: string | undefined): ThemeSide {
	return raw === "light" ? "light" : "dark";
}

/** A side's chosen theme; an unknown id (a newer version's theme) or one of the other side shows the side's default. */
export function sideThemeFor(side: ThemeSide, raw: string | undefined): AppTheme {
	return isAppTheme(raw) && themeDefinition(raw).mode === side ? raw : DEFAULT_THEME_BY_MODE[side];
}

/** Which side shows: the device's while the mode follows it, else the one the user fixed. */
export function activeSideFor(
	mode: ThemeMode,
	manualSide: ThemeSide,
	prefersDark: boolean,
): ThemeSide {
	if (mode === "system") return prefersDark ? "dark" : "light";
	return manualSide;
}

/** What Settings > Appearance shows as one choice: the device-local mode and side together. */
export type AppearanceMode = ThemeSide | "system";

export const APPEARANCE_MODE_LABELS: Record<AppearanceMode, string> = {
	light: "Light",
	dark: "Dark",
	system: "System",
};

export function appearanceModeFor(mode: ThemeMode, manualSide: ThemeSide): AppearanceMode {
	return mode === "system" ? "system" : manualSide;
}

function subscribeColorScheme(onChange: () => void): () => void {
	try {
		const query = matchMedia(DARK_SCHEME_QUERY);
		query.addEventListener("change", onChange);
		return () => query.removeEventListener("change", onChange);
	} catch {
		return () => {};
	}
}

function prefersDarkScheme(): boolean {
	try {
		return matchMedia(DARK_SCHEME_QUERY).matches;
	} catch {
		return false;
	}
}

export function themeColorFor(theme: AppTheme, isEinkMode: boolean): string {
	return isEinkMode ? EINK_BACKGROUND : themeDefinition(theme).background;
}

/** The installed web app's title bar (and Android Chrome's toolbar) follows the theme. */
export function applyThemeColor(color: string): void {
	const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
	if (meta) meta.content = color;
}

function readCachedEinkMode(): boolean {
	try {
		return localStorage.getItem(EINK_CACHE_KEY) === "1";
	} catch {
		return false;
	}
}

/** What boot/theme.js needs to paint the right theme before the settings load. */
export type ThemeCache = { mode: ThemeMode; light: AppTheme; dark: AppTheme };

export function applyAppearance(
	theme: AppTheme,
	appFontSize: number,
	isEinkMode: boolean,
	cache?: ThemeCache,
) {
	// Apply to both: <html> so shadcn portals inherit, <body> so legacy Ionic
	// CSS (monochrome.css uses `body.dark` selectors) still fires during the
	// migration. Drop the body class once Ionic is fully removed.
	for (const el of [document.documentElement, document.body]) {
		el.classList.remove(...ALL_THEME_CLASSES);
		el.classList.add(...themeClasses(theme));
		el.classList.toggle(EINK_CLASS, isEinkMode);
	}
	document.documentElement.style.fontSize = `${appFontSize}px`;
	const background = themeColorFor(theme, isEinkMode);
	applyThemeColor(background);
	// The desktop window starts in this colour next time, so it opens without a flash.
	getDesktopBridge()
		?.window.setBackground?.(background)
		.catch(() => {});
	// Cache so index.html's inline script can apply synchronously on next load,
	// avoiding a flash of unstyled background before the DB hydrates.
	try {
		localStorage.setItem(THEME_CACHE_KEY, theme);
		localStorage.setItem(THEME_MODE_CACHE_KEY, cache?.mode ?? "manual");
		if (cache) {
			localStorage.setItem(THEME_LIGHT_CACHE_KEY, cache.light);
			localStorage.setItem(THEME_DARK_CACHE_KEY, cache.dark);
		}
		localStorage.setItem(EINK_CACHE_KEY, isEinkMode ? "1" : "0");
	} catch {}
}

/** `Dark` means light icons, for a dark page under the edge-to-edge bars. */
export function systemBarsStyleFor(theme: AppTheme): SystemBarsStyle {
	return isDarkTheme(theme) ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
}

interface ThemeContextValue {
	/** The theme in effect: `light` while e-ink mode overrides the chosen one. */
	theme: AppTheme;
	/** The side showing now, light or dark, as e-ink mode leaves it. */
	activeSide: ThemeSide;
	themeLight: AppTheme;
	themeDark: AppTheme;
	/** On this device only: Light, Dark, or System (the device's light or dark). */
	appearanceMode: AppearanceMode;
	isEinkMode: boolean;
	/** Makes `t` its side's theme; which side shows is the mode's alone. */
	setTheme: (t: AppTheme) => void;
	setAppearanceMode: (mode: AppearanceMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const { data: settings } = queryHooks.useSettings();
	const saveMutation = queryHooks.useSaveSettings();

	// Until settings load, trust what index.html already painted from the cache.
	const isEinkMode = settings ? settings.einkMode : readCachedEinkMode();
	const isLoaded = settings !== undefined;
	const themeMode = themeModeFor(settings?.themeMode);
	const manualSide = themeSideFor(settings?.themeManual);
	const themeLight = sideThemeFor("light", settings?.themeLight);
	const themeDark = sideThemeFor("dark", settings?.themeDark);
	const prefersDark = useSyncExternalStore(subscribeColorScheme, prefersDarkScheme);
	const activeSide = activeSideFor(themeMode, manualSide, prefersDark);
	const chosen = activeSide === "dark" ? themeDark : themeLight;
	const theme: AppTheme = isEinkMode ? "light" : chosen;
	const appearanceMode = appearanceModeFor(themeMode, manualSide);
	const appFontSize = settings?.appFontSize ?? DEFAULT_SETTINGS.APP_FONT_SIZE;

	const rawReaderTheme = settings?.readerTheme;
	const setTheme = useCallback(
		(t: AppTheme) => {
			const side = themeDefinition(t).mode;
			const legacy = legacyThemeFor(t);
			const patch = {
				...(side === "light" ? { themeLight: t } : { themeDark: t }),
				...(legacy !== rawReaderTheme ? { readerTheme: legacy } : {}),
			};
			saveMutation.mutate(patch);
		},
		[saveMutation, rawReaderTheme],
	);
	const setAppearanceMode = useCallback(
		(mode: AppearanceMode) => {
			if (mode === appearanceMode) return;
			saveMutation.mutate(
				mode === "system" ? { themeMode: "system" } : { themeMode: "manual", themeManual: mode },
			);
		},
		[saveMutation, appearanceMode],
	);

	// Only once settings have loaded: applying the defaults first would strip
	// the cached classes and flash a dark frame, a full panel refresh on e-ink.
	useEffect(() => {
		if (!isLoaded) return;
		applyAppearance(theme, appFontSize, isEinkMode, {
			mode: themeMode,
			light: themeLight,
			dark: themeDark,
		});
	}, [isLoaded, theme, appFontSize, isEinkMode, themeMode, themeLight, themeDark]);

	useEffect(() => {
		if (!isLoaded || !Capacitor.isNativePlatform()) return;
		SystemBars.setStyle({ style: systemBarsStyleFor(theme) }).catch((err) =>
			log.warn("theme", "system bars style failed:", err),
		);
	}, [isLoaded, theme]);

	return (
		<ThemeContext.Provider
			value={{
				theme,
				activeSide,
				themeLight,
				themeDark,
				appearanceMode,
				isEinkMode,
				setTheme,
				setAppearanceMode,
			}}
		>
			{/* CSS cannot reach framer-motion; this makes every motion component jump to its end state. */}
			<MotionConfig skipAnimations={isEinkMode} reducedMotion={isEinkMode ? "always" : "user"}>
				{children}
			</MotionConfig>
		</ThemeContext.Provider>
	);
};

export function useTheme(): ThemeContextValue {
	const ctx = useContext(ThemeContext);
	if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
	return ctx;
}
