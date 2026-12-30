import {
	changelog,
	DEFAULT_SETTINGS,
	type ReaderTheme,
	SYNCED_SETTING_KEYS,
	type ThemeSide,
} from "@lesefluss/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { type Settings, settings } from "../schema";

const SETTINGS_ID = 1;

/**
 * A fresh install takes the system's dark or light scheme, which index.html
 * already painted. A seeded default rather than a save, so it never counts as
 * an edit that could outrank the account's synced theme.
 */
function systemReaderTheme(): ReaderTheme {
	try {
		return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
	} catch {
		return DEFAULT_SETTINGS.READER_THEME;
	}
}

/**
 * Fetch the single settings row (id=1), inserting defaults if it doesn't exist yet.
 */
export async function getSettings(): Promise<Settings> {
	const rows = await db.select().from(settings).where(eq(settings.id, SETTINGS_ID));

	if (rows.length > 0) return rows[0];

	// First run - seed defaults
	const seededTheme = systemReaderTheme();
	const seededSide: ThemeSide = seededTheme === "dark" ? "dark" : "light";
	const defaults = {
		id: SETTINGS_ID,
		wpm: DEFAULT_SETTINGS.WPM,
		delayComma: DEFAULT_SETTINGS.DELAY_COMMA,
		delayPeriod: DEFAULT_SETTINGS.DELAY_PERIOD,
		accelStart: DEFAULT_SETTINGS.ACCEL_START,
		accelRate: DEFAULT_SETTINGS.ACCEL_RATE,
		xOffset: DEFAULT_SETTINGS.X_OFFSET,
		focalLetterColor: DEFAULT_SETTINGS.FOCAL_LETTER_COLOR,
		wordOffset: DEFAULT_SETTINGS.WORD_OFFSET,
		inverse: DEFAULT_SETTINGS.INVERSE,
		bleOn: DEFAULT_SETTINGS.BLE_ON,
		devMode: DEFAULT_SETTINGS.DEV_MODE,
		displayOffTimeout: DEFAULT_SETTINGS.DISPLAY_OFF_TIMEOUT,
		deepSleepTimeout: DEFAULT_SETTINGS.DEEP_SLEEP_TIMEOUT,
		brightness: DEFAULT_SETTINGS.BRIGHTNESS,
		readerTheme: seededTheme,
		readerFontSize: DEFAULT_SETTINGS.READER_FONT_SIZE,
		readerFontFamily: DEFAULT_SETTINGS.READER_FONT_FAMILY,
		readerBold: DEFAULT_SETTINGS.READER_BOLD,
		readerTextAlign: DEFAULT_SETTINGS.READER_TEXT_ALIGN,
		readerHyphenation: null,
		readerCustomFont: null,
		readerRuler: DEFAULT_SETTINGS.READER_RULER,
		readerRulerLines: DEFAULT_SETTINGS.READER_RULER_LINES,
		readerLineSpacing: DEFAULT_SETTINGS.READER_LINE_SPACING,
		readerMargin: DEFAULT_SETTINGS.READER_MARGIN,
		readerLetterSpacing: DEFAULT_SETTINGS.READER_LETTER_SPACING,
		readerWordSpacing: DEFAULT_SETTINGS.READER_WORD_SPACING,
		readerParagraphSpacing: DEFAULT_SETTINGS.READER_PARAGRAPH_SPACING,
		readerActiveWordUnderline: DEFAULT_SETTINGS.READER_ACTIVE_WORD_UNDERLINE,
		readerGlossaryUnderline: DEFAULT_SETTINGS.READER_GLOSSARY_UNDERLINE,
		showReadingTime: DEFAULT_SETTINGS.SHOW_READING_TIME,
		showLiveWpm: DEFAULT_SETTINGS.SHOW_LIVE_WPM,
		speedWindow: DEFAULT_SETTINGS.SPEED_WINDOW,
		defaultReaderMode: DEFAULT_SETTINGS.DEFAULT_READER_MODE,
		paginationStyle: DEFAULT_SETTINGS.PAGINATION_STYLE,
		onboardingCompleted: DEFAULT_SETTINGS.ONBOARDING_COMPLETED,
		appFontSize: DEFAULT_SETTINGS.APP_FONT_SIZE,
		pageTurnAnimation: DEFAULT_SETTINGS.PAGE_TURN_ANIMATION,
		pageTurnStyle: DEFAULT_SETTINGS.PAGE_TURN_STYLE,
		autoOpenLastBook: DEFAULT_SETTINGS.AUTO_OPEN_LAST_BOOK,
		showSessionSummary: DEFAULT_SETTINGS.SHOW_SESSION_SUMMARY,
		einkMode: DEFAULT_SETTINGS.EINK_MODE,
		volumeKeyPageTurn: null,
		volumeKeyInvert: DEFAULT_SETTINGS.VOLUME_KEY_INVERT,
		themeMode: DEFAULT_SETTINGS.THEME_MODE,
		themeLight: DEFAULT_SETTINGS.THEME_LIGHT,
		themeDark: DEFAULT_SETTINGS.THEME_DARK,
		themeManual: seededSide,
		themeScheduleFrom: DEFAULT_SETTINGS.THEME_SCHEDULE_FROM,
		themeScheduleTo: DEFAULT_SETTINGS.THEME_SCHEDULE_TO,
		themeKept: "",
		readerKeepScreenOn: DEFAULT_SETTINGS.READER_KEEP_SCREEN_ON,
		readerOrientation: DEFAULT_SETTINGS.READER_ORIENTATION,
		readerFullscreen: DEFAULT_SETTINGS.READER_FULLSCREEN,
		readerSystemBrightness: DEFAULT_SETTINGS.READER_SYSTEM_BRIGHTNESS,
		readerBrightness: DEFAULT_SETTINGS.READER_BRIGHTNESS,
		readerColumns: DEFAULT_SETTINGS.READER_COLUMNS,
		readerTextWidth: DEFAULT_SETTINGS.READER_TEXT_WIDTH,
		readerStatusLine: DEFAULT_SETTINGS.READER_STATUS_LINE,
		readerStatusItems: DEFAULT_SETTINGS.READER_STATUS_ITEMS,
		tapZones: DEFAULT_SETTINGS.TAP_ZONES,
		autoScrollSpeed: DEFAULT_SETTINGS.AUTO_SCROLL_SPEED,
		useOwnStorage: DEFAULT_SETTINGS.USE_OWN_STORAGE,
		ttsWpm: DEFAULT_SETTINGS.TTS_WPM,
		ttsPitch: DEFAULT_SETTINGS.TTS_PITCH,
		ttsRewindWords: DEFAULT_SETTINGS.TTS_REWIND_WORDS,
		ttsVoices: DEFAULT_SETTINGS.TTS_VOICES,
		ttsFollow: DEFAULT_SETTINGS.TTS_FOLLOW,
		rsvpAudio: DEFAULT_SETTINGS.RSVP_AUDIO,
		ambienceMix: null,
		ambienceOn: DEFAULT_SETTINGS.AMBIENCE_ON,
		ambienceAutoStart: DEFAULT_SETTINGS.AMBIENCE_AUTO_START,
		dictionaryOrder: "",
		wiktionaryEnabled: true,
		wikipediaEnabled: true,
		// Per-resource sync opt-outs default on; local-only, never synced.
		syncHighlights: true,
		syncGlossary: true,
		syncStats: true,
		// Fresh installs start "caught up" — only changelog entries published
		// after install will appear in the What's New dialog.
		lastSeenChangelogDate: changelog[0]?.date ?? "",
		updatedAt: Date.now(),
	};

	await db.insert(settings).values(defaults);
	return defaults;
}

const syncedKeys: ReadonlySet<string> = new Set(SYNCED_SETTING_KEYS);

/**
 * Persist updated settings. Only call with fields you want to change.
 * `updatedAt` drives sync last-write-wins, so it moves only when the patch
 * carries a synced field: a local-only write (onboarding, sync toggles) must not make this
 * device's row beat the server's. Pass `updatedAt` to replay a remote revision.
 */
export async function saveSettings(
	patch: Partial<Omit<Settings, "id" | "updatedAt">>,
	updatedAt?: number,
): Promise<void> {
	const hasSyncedField = Object.keys(patch).some((k) => syncedKeys.has(k));
	const stamp = updatedAt ?? (hasSyncedField ? serverNow() : undefined);
	await db
		.update(settings)
		.set(stamp === undefined ? patch : { ...patch, updatedAt: stamp })
		.where(eq(settings.id, SETTINGS_ID));
}

/** Fills in a mix never set on this device; the settings revision stays, as nothing was edited. */
export async function adoptUnsetAmbienceMix(ambienceMix: string): Promise<void> {
	await db
		.update(settings)
		.set({ ambienceMix, ambienceOn: false })
		.where(and(eq(settings.id, SETTINGS_ID), isNull(settings.ambienceMix)));
}

/** Moves the settings revision by `offsetMs`, never below 0; see `shiftBookStamps`. */
export async function shiftSettingsStamp(offsetMs: number): Promise<void> {
	await db
		.update(settings)
		.set({ updatedAt: sql`max(${settings.updatedAt} + ${offsetMs}, 0)` })
		.where(eq(settings.id, SETTINGS_ID));
}

/** The settings counterpart of `adoptBookStamps`. */
export async function adoptSettingsStamp(pushed: number, stored: number): Promise<void> {
	if (stored >= pushed) return;
	await db
		.update(settings)
		.set({ updatedAt: stored })
		.where(and(eq(settings.id, SETTINGS_ID), eq(settings.updatedAt, pushed)));
}
