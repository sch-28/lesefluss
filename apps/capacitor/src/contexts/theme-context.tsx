import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { DEFAULT_SETTINGS, type ThemeMode, type ThemeSide } from "@lesefluss/core";
import { EINK_CLASS } from "@lesefluss/ui/use-prefers-reduced-motion";
import { MotionConfig } from "framer-motion";
import type React from "react";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { toast } from "../components/toast";
import { useIsForeground } from "../hooks/use-is-foreground";
import { queryHooks } from "../services/db/hooks";
import { getDesktopBridge } from "../services/desktop";
import {
	type CustomTheme,
	DEFAULT_CUSTOM_COLORS,
	deriveThemeTokens,
	isCustomThemeId,
} from "../theme/custom-theme";
import { useSystemThemes } from "../theme/material-you";
import {
	DEFAULT_THEME_BY_MODE,
	EINK_BACKGROUND,
	legacyThemeFor,
	THEME_REGISTRY,
	type ThemeId,
	themeDefinition,
} from "../theme/registry";
import { scheduleCacheValue, scheduledSide, scheduleTimerDelay } from "../theme/schedule";
import { log } from "../utils/log";
import { keptThemeIds, useHardToReadGuard, withKeptTheme } from "./use-hard-to-read-guard";

export type AppTheme = ThemeId;

const THEME_CACHE_KEY = "app-theme";
const THEME_MODE_CACHE_KEY = "app-theme-mode";
const THEME_LIGHT_CACHE_KEY = "app-theme-light";
const THEME_DARK_CACHE_KEY = "app-theme-dark";
const EINK_CACHE_KEY = "app-eink";
const CUSTOM_CACHE_KEY = "app-theme-custom";
const SCHEDULE_CACHE_KEY = "app-theme-schedule";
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
	return raw === "system" || raw === "scheduled" ? raw : "manual";
}

export function themeSideFor(raw: string | undefined): ThemeSide {
	return raw === "light" ? "light" : "dark";
}

/** A side's chosen theme; an unknown id (a newer version's theme) or one of the other side shows the side's default. */
export function sideThemeFor(side: ThemeSide, raw: string | undefined): AppTheme {
	return isAppTheme(raw) && themeDefinition(raw).mode === side ? raw : DEFAULT_THEME_BY_MODE[side];
}

/** A side's choice as the app shows it: a custom theme rides on its side's default built-in. */
export type SideTheme = {
	/** The id the settings hold: a built-in theme's or a custom theme's. */
	id: string;
	base: AppTheme;
	custom: CustomTheme | null;
};

/**
 * A custom id that is missing (deleted, not synced yet) or of the other side shows the side's default;
 * so does a Material You id on a device without dynamic colours.
 */
export function resolveSideTheme(
	side: ThemeSide,
	raw: string | undefined,
	customThemes: readonly CustomTheme[],
): SideTheme {
	const custom = raw ? customThemes.find((t) => t.id === raw && t.mode === side) : undefined;
	if (custom) return { id: custom.id, base: DEFAULT_THEME_BY_MODE[side], custom };
	const base = sideThemeFor(side, raw);
	return { id: base, base, custom: null };
}

/** Which side shows: the device's or the schedule's while the mode follows one, else the one the user fixed. */
export function activeSideFor(
	mode: ThemeMode,
	manualSide: ThemeSide,
	prefersDark: boolean,
	scheduleSide: ThemeSide = "light",
): ThemeSide {
	if (mode === "system") return prefersDark ? "dark" : "light";
	if (mode === "scheduled") return scheduleSide;
	return manualSide;
}

/** What Settings > Appearance shows as one choice: the device-local mode and side together. */
export type AppearanceMode = ThemeSide | "system" | "scheduled";

export const APPEARANCE_MODE_LABELS: Record<AppearanceMode, string> = {
	light: "Light",
	dark: "Dark",
	system: "System",
	scheduled: "Scheduled",
};

export function appearanceModeFor(mode: ThemeMode, manualSide: ThemeSide): AppearanceMode {
	return mode === "manual" ? manualSide : mode;
}

/**
 * The side the schedule shows now, re-read when a set time passes and whenever the app
 * comes back, so a phone that slept through the change shows the right side at once.
 */
export function useScheduledSide(isOn: boolean, from: string, to: string): ThemeSide {
	const [side, setSide] = useState(() => scheduledSide(new Date(), from, to));
	const isForeground = useIsForeground();
	useEffect(() => {
		if (!isOn || !isForeground) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const check = () => {
			const now = new Date();
			setSide(scheduledSide(now, from, to));
			timer = setTimeout(check, scheduleTimerDelay(now, from, to));
		};
		check();
		return () => clearTimeout(timer);
	}, [isOn, isForeground, from, to]);
	return side;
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
export type ThemeCache = {
	mode: ThemeMode;
	light: AppTheme;
	dark: AppTheme;
	/** The set times, while the mode is scheduled. */
	schedule?: { from: string; to: string };
	/** Each side's custom theme, if one is chosen there. */
	custom?: { light: CustomTheme | null; dark: CustomTheme | null };
};

/** Every property a custom theme sets inline, to clear when another theme takes over. */
const CUSTOM_TOKEN_NAMES = Object.keys(deriveThemeTokens("light", DEFAULT_CUSTOM_COLORS.light));

type CachedCustom = { background: string; tokens: Record<string, string> };

function cachedCustom(theme: CustomTheme | null): CachedCustom | null {
	return theme
		? { background: theme.colors.background, tokens: deriveThemeTokens(theme.mode, theme.colors) }
		: null;
}

/**
 * Inline on <html> and <body> both: <body> carries the theme classes too, and a class
 * rule on it would win over values it inherits from <html>.
 */
function applyCustomTokens(tokens: Record<string, string> | null) {
	for (const el of [document.documentElement, document.body]) {
		for (const name of CUSTOM_TOKEN_NAMES) el.style.removeProperty(name);
		if (tokens)
			for (const [name, value] of Object.entries(tokens)) el.style.setProperty(name, value);
		// The boot CSS paints `html.dark, body.dark` in the built-in colour, which beats var(--background).
		if (tokens) el.style.setProperty("background-color", tokens["--background"]);
		else el.style.removeProperty("background-color");
	}
}

export function applyAppearance(
	theme: AppTheme,
	appFontSize: number,
	isEinkMode: boolean,
	cache?: ThemeCache,
	custom: CustomTheme | null = null,
) {
	// Apply to both: <html> so shadcn portals inherit, <body> so legacy Ionic
	// CSS (monochrome.css uses `body.dark` selectors) still fires during the
	// migration. Drop the body class once Ionic is fully removed.
	for (const el of [document.documentElement, document.body]) {
		el.classList.remove(...ALL_THEME_CLASSES);
		el.classList.add(...themeClasses(theme));
		el.classList.toggle(EINK_CLASS, isEinkMode);
	}
	// E-ink keeps its own grey-safe palette, so a custom theme steps aside there.
	const shownCustom = isEinkMode ? null : custom;
	applyCustomTokens(shownCustom ? deriveThemeTokens(shownCustom.mode, shownCustom.colors) : null);
	document.documentElement.style.fontSize = `${appFontSize}px`;
	const background = shownCustom?.colors.background ?? themeColorFor(theme, isEinkMode);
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
			if (cache.schedule)
				localStorage.setItem(
					SCHEDULE_CACHE_KEY,
					scheduleCacheValue(cache.schedule.from, cache.schedule.to),
				);
			else localStorage.removeItem(SCHEDULE_CACHE_KEY);
			localStorage.setItem(
				CUSTOM_CACHE_KEY,
				JSON.stringify({
					light: cachedCustom(cache.custom?.light ?? null),
					dark: cachedCustom(cache.custom?.dark ?? null),
				}),
			);
		}
		localStorage.setItem(EINK_CACHE_KEY, isEinkMode ? "1" : "0");
	} catch {}
}

/** `Dark` means light icons, for a dark page under the edge-to-edge bars. */
export function systemBarsStyleFor(theme: AppTheme): SystemBarsStyle {
	return isDarkTheme(theme) ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
}

interface ThemeContextValue {
	/**
	 * The built-in theme in effect: `light` while e-ink mode overrides the chosen one, and a
	 * custom theme's side default under it, so its light or dark branches still apply.
	 */
	theme: AppTheme;
	/** The custom theme in effect, painted over `theme`; null under e-ink. */
	customTheme: CustomTheme | null;
	/** The chosen theme's id on the side showing now, for a picker's pressed state. */
	selectedTheme: string;
	/** The name of the theme in effect. */
	themeLabel: string;
	/** The side showing now, light or dark, as e-ink mode leaves it. */
	activeSide: ThemeSide;
	/** Each side's chosen theme id, a built-in's or a custom theme's. */
	themeLight: string;
	themeDark: string;
	customThemes: readonly CustomTheme[];
	/** Material You, light and dark, where the device has dynamic colours; else empty. */
	systemThemes: readonly CustomTheme[];
	/** On this device only: Light, Dark, System (the device's light or dark) or Scheduled. */
	appearanceMode: AppearanceMode;
	/** On this device only: dark from `scheduleFrom` until `scheduleTo`, local time. */
	scheduleFrom: string;
	scheduleTo: string;
	isEinkMode: boolean;
	/**
	 * Makes `id` (built-in or custom) its side's theme; which side shows is the mode's alone.
	 * `added` is a custom theme just created, before the list has it.
	 */
	setTheme: (id: string, added?: CustomTheme) => void;
	setAppearanceMode: (mode: AppearanceMode) => void;
	setSchedule: (times: { from?: string; to?: string }) => void;
	/** Asks "Keep this theme?" if this custom theme, just edited here, turns out hard to read. */
	checkEditedTheme: (id: string) => void;
	/** Back to System with the default light and dark themes; custom themes stay. */
	resetTheme: () => void;
}

const NO_CUSTOM_THEMES: readonly CustomTheme[] = [];

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const { data: settings } = queryHooks.useSettings();
	const { data: loadedCustomThemes } = queryHooks.useCustomThemes();
	const customThemes = loadedCustomThemes ?? NO_CUSTOM_THEMES;
	const loadedSystemThemes = useSystemThemes();
	const systemThemes = loadedSystemThemes ?? NO_CUSTOM_THEMES;
	const themeChoices = useMemo(
		() => [...systemThemes, ...customThemes],
		[systemThemes, customThemes],
	);
	const saveMutation = queryHooks.useSaveSettings();

	// Until settings load, trust what index.html already painted from the cache.
	const isEinkMode = settings ? settings.einkMode : readCachedEinkMode();
	// A custom theme chosen before the list loads would otherwise flash its side's default.
	const isLoaded =
		settings !== undefined && loadedCustomThemes !== undefined && loadedSystemThemes !== undefined;
	const themeMode = themeModeFor(settings?.themeMode);
	const manualSide = themeSideFor(settings?.themeManual);
	const lightSide = resolveSideTheme("light", settings?.themeLight, themeChoices);
	const darkSide = resolveSideTheme("dark", settings?.themeDark, themeChoices);
	const prefersDark = useSyncExternalStore(subscribeColorScheme, prefersDarkScheme);
	const scheduleFrom = settings?.themeScheduleFrom ?? DEFAULT_SETTINGS.THEME_SCHEDULE_FROM;
	const scheduleTo = settings?.themeScheduleTo ?? DEFAULT_SETTINGS.THEME_SCHEDULE_TO;
	const scheduleSide = useScheduledSide(themeMode === "scheduled", scheduleFrom, scheduleTo);
	const activeSide = activeSideFor(themeMode, manualSide, prefersDark, scheduleSide);
	const chosen = activeSide === "dark" ? darkSide : lightSide;
	const theme: AppTheme = isEinkMode ? "light" : chosen.base;
	const customTheme = isEinkMode ? null : chosen.custom;
	const themeLabel = customTheme?.name ?? themeDefinition(theme).label;
	const appearanceMode = appearanceModeFor(themeMode, manualSide);
	const appFontSize = settings?.appFontSize ?? DEFAULT_SETTINGS.APP_FONT_SIZE;

	const rawReaderTheme = settings?.readerTheme;
	const [armedId, setArmedId] = useState<string | null>(null);
	const setTheme = useCallback(
		(id: string, added?: CustomTheme) => {
			const custom = added?.id === id ? added : themeChoices.find((t) => t.id === id);
			if (!custom && !isAppTheme(id)) return;
			setArmedId(isCustomThemeId(id) ? id : null);
			const side = custom ? custom.mode : themeDefinition(id as AppTheme).mode;
			const legacy = custom ? custom.mode : legacyThemeFor(id as AppTheme);
			const patch = {
				...(side === "light" ? { themeLight: id } : { themeDark: id }),
				...(legacy !== rawReaderTheme ? { readerTheme: legacy } : {}),
			};
			saveMutation.mutate(patch);
		},
		[saveMutation, rawReaderTheme, themeChoices],
	);
	const setAppearanceMode = useCallback(
		(mode: AppearanceMode) => {
			if (mode === appearanceMode) return;
			saveMutation.mutate(
				mode === "system" || mode === "scheduled"
					? { themeMode: mode }
					: { themeMode: "manual", themeManual: mode },
			);
		},
		[saveMutation, appearanceMode],
	);
	const setSchedule = useCallback(
		({ from, to }: { from?: string; to?: string }) => {
			saveMutation.mutate({
				...(from ? { themeScheduleFrom: from } : {}),
				...(to ? { themeScheduleTo: to } : {}),
			});
		},
		[saveMutation],
	);
	const resetTheme = useCallback(() => {
		const side = activeSideFor("system", manualSide, prefersDark);
		const before = settings && {
			themeMode: settings.themeMode,
			themeManual: settings.themeManual,
			themeLight: settings.themeLight,
			themeDark: settings.themeDark,
			readerTheme: settings.readerTheme,
		};
		saveMutation.mutate({
			themeMode: "system",
			themeLight: DEFAULT_THEME_BY_MODE.light,
			themeDark: DEFAULT_THEME_BY_MODE.dark,
			readerTheme: legacyThemeFor(DEFAULT_THEME_BY_MODE[side]),
		});
		toast.success("Theme reset to default.", {
			id: "theme-reset",
			action: before ? { label: "Undo", onClick: () => saveMutation.mutate(before) } : undefined,
		});
	}, [saveMutation, manualSide, prefersDark, settings]);

	const rawKept = settings?.themeKept;
	const kept = useMemo(() => keptThemeIds(rawKept), [rawKept]);
	useHardToReadGuard({
		isLoaded,
		armedId,
		shown: customTheme,
		sideIds: { light: lightSide.id, dark: darkSide.id },
		kept,
		onKeep: (id) => {
			setArmedId(null);
			saveMutation.mutate({ themeKept: withKeptTheme(rawKept, id) });
		},
		onRevert: setTheme,
	});

	// Only once settings have loaded: applying the defaults first would strip
	// the cached classes and flash a dark frame, a full panel refresh on e-ink.
	useEffect(() => {
		if (!isLoaded) return;
		applyAppearance(
			theme,
			appFontSize,
			isEinkMode,
			{
				mode: themeMode,
				schedule: themeMode === "scheduled" ? { from: scheduleFrom, to: scheduleTo } : undefined,
				light: lightSide.base,
				dark: darkSide.base,
				custom: { light: lightSide.custom, dark: darkSide.custom },
			},
			customTheme,
		);
	}, [
		isLoaded,
		theme,
		appFontSize,
		isEinkMode,
		themeMode,
		scheduleFrom,
		scheduleTo,
		lightSide.base,
		darkSide.base,
		lightSide.custom,
		darkSide.custom,
		customTheme,
	]);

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
				customTheme,
				selectedTheme: isEinkMode ? theme : chosen.id,
				themeLabel,
				activeSide,
				themeLight: lightSide.id,
				themeDark: darkSide.id,
				customThemes,
				systemThemes,
				appearanceMode,
				scheduleFrom,
				scheduleTo,
				isEinkMode,
				setTheme,
				setAppearanceMode,
				setSchedule,
				checkEditedTheme: setArmedId,
				resetTheme,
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
