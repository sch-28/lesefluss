import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { DEFAULT_SETTINGS, type ThemeMode } from "@lesefluss/core";
import { EINK_CLASS } from "@lesefluss/ui/use-prefers-reduced-motion";
import { MotionConfig } from "framer-motion";
import type React from "react";
import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from "react";
import { queryHooks } from "../services/db/hooks";
import { getDesktopBridge } from "../services/desktop";
import {
	DEFAULT_THEME_BY_MODE,
	EINK_BACKGROUND,
	THEME_REGISTRY,
	type ThemeId,
	themeDefinition,
} from "../theme/registry";
import { log } from "../utils/log";

export type AppTheme = ThemeId;

const THEME_CACHE_KEY = "app-theme";
const THEME_MODE_CACHE_KEY = "app-theme-mode";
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

/** A theme synced from a newer app version that this build doesn't know falls back to dark. */
export function storedThemeFor(raw: string | undefined): AppTheme {
	return isAppTheme(raw) ? raw : DEFAULT_THEME_BY_MODE.dark;
}

export function themeModeFor(raw: string | undefined): ThemeMode {
	return raw === "system" ? "system" : "manual";
}

/** What the device's light or dark setting picks, when the mode follows it. */
export function systemThemeFor(prefersDark: boolean): AppTheme {
	return DEFAULT_THEME_BY_MODE[prefersDark ? "dark" : "light"];
}

/** The theme the app shows, before e-ink mode overrides it. */
export function effectiveThemeFor(
	storedTheme: AppTheme,
	mode: ThemeMode,
	prefersDark: boolean,
): AppTheme {
	return mode === "system" ? systemThemeFor(prefersDark) : storedTheme;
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

export function applyAppearance(
	theme: AppTheme,
	appFontSize: number,
	isEinkMode: boolean,
	mode: ThemeMode = "manual",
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
		localStorage.setItem(THEME_MODE_CACHE_KEY, mode);
		localStorage.setItem(EINK_CACHE_KEY, isEinkMode ? "1" : "0");
	} catch {}
}

/** `Dark` means light icons, for a dark page under the edge-to-edge bars. */
export function systemBarsStyleFor(theme: AppTheme): SystemBarsStyle {
	return isDarkTheme(theme) ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
}

interface ThemeContextValue {
	/** The theme in effect: `light` while e-ink mode overrides the stored one. */
	theme: AppTheme;
	/** What the user picked. E-ink mode and the system mode never change it, since it syncs to other devices. */
	storedTheme: AppTheme;
	/** On this device only: "system" shows dark or light as the device is set, over the stored theme. */
	themeMode: ThemeMode;
	isEinkMode: boolean;
	/** An explicit pick: it also leaves the system mode. */
	setTheme: (t: AppTheme) => void;
	setThemeMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const { data: settings } = queryHooks.useSettings();
	const saveMutation = queryHooks.useSaveSettings();

	const storedTheme = storedThemeFor(settings?.readerTheme);
	// Until settings load, trust what index.html already painted from the cache.
	const isEinkMode = settings ? settings.einkMode : readCachedEinkMode();
	const isLoaded = settings !== undefined;
	const themeMode = themeModeFor(settings?.themeMode);
	const prefersDark = useSyncExternalStore(subscribeColorScheme, prefersDarkScheme);
	const theme: AppTheme = isEinkMode
		? "light"
		: effectiveThemeFor(storedTheme, themeMode, prefersDark);
	const appFontSize = settings?.appFontSize ?? DEFAULT_SETTINGS.APP_FONT_SIZE;

	const rawTheme = settings?.readerTheme;
	const setTheme = useCallback(
		(t: AppTheme) => {
			const patch = {
				...(t !== rawTheme ? { readerTheme: t } : {}),
				...(themeMode === "system" ? { themeMode: "manual" as const } : {}),
			};
			if (Object.keys(patch).length > 0) saveMutation.mutate(patch);
		},
		[saveMutation, rawTheme, themeMode],
	);
	const setThemeMode = useCallback(
		(mode: ThemeMode) => {
			if (mode !== themeMode) saveMutation.mutate({ themeMode: mode });
		},
		[saveMutation, themeMode],
	);

	// Only once settings have loaded: applying the defaults first would strip
	// the cached classes and flash a dark frame, a full panel refresh on e-ink.
	useEffect(() => {
		if (!isLoaded) return;
		applyAppearance(theme, appFontSize, isEinkMode, themeMode);
	}, [isLoaded, theme, appFontSize, isEinkMode, themeMode]);

	useEffect(() => {
		if (!isLoaded || !Capacitor.isNativePlatform()) return;
		SystemBars.setStyle({ style: systemBarsStyleFor(theme) }).catch((err) =>
			log.warn("theme", "system bars style failed:", err),
		);
	}, [isLoaded, theme]);

	return (
		<ThemeContext.Provider
			value={{ theme, storedTheme, themeMode, isEinkMode, setTheme, setThemeMode }}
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
