import type { ThemeSide } from "@lesefluss/core";

/** A set time, "HH:MM" in the device's local time. */
export const SCHEDULE_TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A timer could oversleep a time-zone change or a clock set by hand; this bounds how long. */
const MAX_TIMER_MS = 15 * 60_000;

export function clockMinutes(time: string): number | null {
	const match = SCHEDULE_TIME_REGEX.exec(time);
	return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Dark from `from` up to `to`, across midnight when `from` is later; light outside.
 * Equal or unreadable times make no dark window. boot/theme.js repeats this rule.
 */
export function scheduledSide(now: Date, from: string, to: string): ThemeSide {
	const start = clockMinutes(from);
	const end = clockMinutes(to);
	if (start === null || end === null || start === end) return "light";
	const minute = now.getHours() * 60 + now.getMinutes();
	const isDark = start < end ? minute >= start && minute < end : minute >= start || minute < end;
	return isDark ? "dark" : "light";
}

/** The next local moment either set time comes round, after `now`. */
export function nextScheduleChange(now: Date, from: string, to: string): Date | null {
	let next: Date | null = null;
	for (const time of [from, to]) {
		const minutes = clockMinutes(time);
		if (minutes === null) continue;
		for (const dayOffset of [0, 1]) {
			const at = new Date(
				now.getFullYear(),
				now.getMonth(),
				now.getDate() + dayOffset,
				Math.floor(minutes / 60),
				minutes % 60,
			);
			if (at > now && (!next || at < next)) next = at;
		}
	}
	return next;
}

/** How long to wait before looking at the schedule again. */
export function scheduleTimerDelay(now: Date, from: string, to: string): number {
	const next = nextScheduleChange(now, from, to);
	const untilNext = next ? next.getTime() - now.getTime() : MAX_TIMER_MS;
	return Math.min(Math.max(untilNext, 1000), MAX_TIMER_MS);
}

/** What boot/theme.js reads to paint the scheduled side before the settings load. */
export function scheduleCacheValue(from: string, to: string): string {
	return `${from}-${to}`;
}
