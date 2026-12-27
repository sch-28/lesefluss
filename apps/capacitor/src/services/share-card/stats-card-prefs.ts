import type { ProfileStatKey } from "@lesefluss/core";
import { PROFILE_STAT_KEYS } from "@lesefluss/core";
import type { CardPeriod } from "../stats/card-period";
import { CARD_PERIODS } from "../stats/card-period";

/** What the stats card shows is this device's choice, independent of the profile selection; never synced. */
const KEY = "stats-card-prefs";

export type StatsCardPrefs = {
	period: CardPeriod;
	stats: ProfileStatKey[];
	showTitles: boolean;
};

export const DEFAULT_STATS_CARD_PREFS: StatsCardPrefs = {
	period: "year",
	stats: ["booksFinished", "wordsRead", "readingTime"],
	showTitles: false,
};

export function readStatsCardPrefs(): StatsCardPrefs {
	try {
		const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
		if (!raw || typeof raw !== "object") return DEFAULT_STATS_CARD_PREFS;
		const period = CARD_PERIODS.includes(raw.period) ? raw.period : DEFAULT_STATS_CARD_PREFS.period;
		const stats = Array.isArray(raw.stats)
			? PROFILE_STAT_KEYS.filter((k) => raw.stats.includes(k))
			: DEFAULT_STATS_CARD_PREFS.stats;
		return { period, stats, showTitles: raw.showTitles === true };
	} catch {
		return DEFAULT_STATS_CARD_PREFS;
	}
}

export function writeStatsCardPrefs(prefs: StatsCardPrefs): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(prefs));
	} catch {
		// Blocked storage keeps the defaults.
	}
}
