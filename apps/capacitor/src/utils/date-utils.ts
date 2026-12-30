/**
 * Local-timezone date helpers used by stats (streaks, heatmaps, hour buckets).
 * All inputs are epoch ms; "local" means the device's current timezone.
 */

import { dayNumberOf, sittingMinutes } from "@lesefluss/core";

const MS_PER_DAY = 86_400_000;
const TWELVE_HOURS_MS = 12 * 3_600_000;

export function startOfLocalDay(epochMs: number): number {
	const d = new Date(epochMs);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
}

export function daysBetweenLocal(a: number, b: number): number {
	return Math.round((startOfLocalDay(b) - startOfLocalDay(a)) / MS_PER_DAY);
}

export function localDateKey(epochMs: number): string {
	const d = new Date(epochMs);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

/**
 * Step one local day backwards. Subtracting 12h then snapping to start-of-day
 * is robust to DST: the 1-hour shift never crosses a 12h gap.
 */
export function previousLocalDayStart(localDayStart: number): number {
	return startOfLocalDay(localDayStart - TWELVE_HOURS_MS);
}

/** The app's one duration format: "0 min", "30 min", "1h", "4h 12m". Floors to whole minutes. */
export function formatDuration(ms: number): string {
	const min = Math.max(0, Math.floor(ms / 60_000));
	if (min < 60) return `${min} min`;
	const h = Math.floor(min / 60);
	const r = min % 60;
	return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

/** Whole minutes in the same format: "42 min", "1h 15m". */
export function formatMinutes(minutes: number): string {
	return formatDuration(minutes * 60_000);
}

/**
 * Whole minutes against a need: "19 of 30 min", in hours once either reaches an hour. Each
 * figure keeps its parts on one line (no-break space), so a wrap never reads "of 1h" / "30m".
 */
export function formatMinutesOf(read: number, needed: number, separator: string): string {
	if (Math.max(read, needed) < 60) return `${read}${separator}${needed} min`;
	const unbroken = (minutes: number) => formatMinutes(minutes).replace(" ", "\u00a0");
	return `${unbroken(read)}${separator}${unbroken(needed)}`;
}

/** A countdown as "m:ss": "4:59", "0:07". Never below "0:00". */
export function formatCountdown(ms: number): string {
	const left = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** A sitting's time as every list and total counts it, so shown rows add up to their total. */
export function shownDurationMs(ms: number): number {
	return sittingMinutes(ms) * 60_000;
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const DATE_WITH_YEAR_FORMAT = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
});

/** "Aug 25" without a year, for chart ticks where a year on some labels would collide. */
export function formatDayMonth(epochMs: number): string {
	return Number.isFinite(epochMs) ? DATE_FORMAT.format(epochMs) : "";
}

type MonthStyle = { month: "long" | "short"; year?: "numeric" | "2-digit" };

/** A month in the app's one locale: "November", "Nov 2026", "Nov 26". */
export function formatMonth(epochMs: number, style: MonthStyle): string {
	return new Date(epochMs).toLocaleDateString("en-US", style);
}

/** The time of day in the device's own hour cycle ("14:05" or "2:05 PM"): a 12h clock is a
 *  personal setting, so this is the one format that follows the device locale. */
export function formatClock(epochMs: number): string {
	return new Date(epochMs).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** `formatClock`'s hour alone, for chart ticks: "14" or "2 PM". */
export function formatClockHour(epochMs: number): string {
	return new Date(epochMs).toLocaleTimeString(undefined, { hour: "numeric" });
}

/** "Tue 14:05", on a share card that reads the same whoever's device made it. */
export function formatWeekdayTime(epochMs: number): string {
	const d = new Date(epochMs);
	const day = d.toLocaleDateString("en-US", { weekday: "short" });
	const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
	return `${day} ${time}`;
}

/** The app's one calendar date format: "Aug 25", with the year when it is not the current one. */
export function formatDate(epochMs: number, now: number = Date.now()): string {
	// Intl's format throws on an invalid time; one bad timestamp must not take down the page.
	if (!Number.isFinite(epochMs)) return "";
	const sameYear = new Date(epochMs).getFullYear() === new Date(now).getFullYear();
	return (sameYear ? DATE_FORMAT : DATE_WITH_YEAR_FORMAT).format(epochMs);
}

/** Coarse relative timestamp: "today", "yesterday", "5d ago", "3w ago", then `formatDate` past 60 days. */
export function formatRelative(epochMs: number, now: number = Date.now()): string {
	const days = daysBetweenLocal(epochMs, now);
	if (days <= 0) return "today";
	if (days === 1) return "yesterday";
	if (days < 7) return `${days}d ago`;
	if (days < 60) return `${Math.floor(days / 7)}w ago`;
	return formatDate(epochMs, now);
}

/** Finer than `formatRelative` for the last day: "just now", "5 min ago", "3h ago". */
export function formatAgo(epochMs: number, now: number = Date.now()): string {
	const diff = now - epochMs;
	if (diff < 60_000) return "just now";
	if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
	if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
	return formatRelative(epochMs, now);
}

/** A moment for "since …": the clock time today, else the calendar date. */
export function formatSince(epochMs: number, now: number = Date.now()): string {
	return daysBetweenLocal(epochMs, now) <= 0 ? formatClock(epochMs) : formatDate(epochMs, now);
}

/** The local `Date` at the given time on a `YYYY-MM-DD` day, or null for anything but a real date. */
export function localDateOfKey(key: string, hours = 0, minutes = 0, seconds = 0): Date | null {
	if (dayNumberOf(key) === null) return null;
	const [y, m, d] = key.split("-").map(Number);
	return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1, hours, minutes, seconds);
}

/** `formatDate` for a `YYYY-MM-DD` key. */
export function formatDayKey(key: string, now: number = Date.now()): string {
	const date = localDateOfKey(key);
	return date ? formatDate(date.getTime(), now) : key;
}

/** A span in whole days, in the app's one spelling: "1d", "23d". */
export function formatDayCount(days: number): string {
	return `${Math.max(0, Math.round(days))}d`;
}
