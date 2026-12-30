import type { ProfileSelectedStats } from "@lesefluss/core";
import { formatDuration } from "../../utils/date-utils";
import { formatCount } from "../../utils/format-number";

export type SelectedStatTile = { label: string; value: string; isStreak?: boolean };

/** What a friend sees: only the stats the owner selected, labelled by the owner's period. */
export function selectedStatTiles(stats: ProfileSelectedStats): SelectedStatTile[] {
	const isYear = stats.period === "year";
	const tiles: SelectedStatTile[] = [];
	if (stats.booksFinished !== undefined) {
		tiles.push({
			label: isYear ? "Finished this year" : "Books finished",
			value: String(stats.booksFinished),
		});
	}
	if (stats.wordsRead !== undefined) {
		tiles.push({
			label: isYear ? "Words this year" : "Words read",
			value: formatCount(stats.wordsRead),
		});
	}
	if (stats.readingTimeMs !== undefined) {
		tiles.push({
			label: isYear ? "Read this year" : "Reading time",
			value: formatDuration(stats.readingTimeMs),
		});
	}
	if (stats.readingSpeedWpm !== undefined) {
		tiles.push({ label: "Reading speed", value: `${stats.readingSpeedWpm} wpm` });
	}
	if (stats.currentStreakDays !== undefined) {
		tiles.push({ label: "Day streak", value: String(stats.currentStreakDays), isStreak: true });
	}
	return tiles;
}
