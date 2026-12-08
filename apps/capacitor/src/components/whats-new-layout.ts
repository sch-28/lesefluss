import type { ChangelogEntry } from "@lesefluss/core";

const MAX_TILES = 3;

export type WhatsNewLayout = {
	tiles: ChangelogEntry[];
	alsoNew: ChangelogEntry[];
	/** The date of the newest release among the entries. */
	newestDate: string | null;
};

/**
 * Tiles are the highlighted entries of every unseen release, newest first, up to
 * MAX_TILES, so someone skipping releases still sees the older headline features;
 * with no highlight at all, the newest release's first entries. The rest is Also new.
 */
export function whatsNewLayout(entries: ChangelogEntry[]): WhatsNewLayout {
	const newestDate = entries.reduce<string | null>(
		(newest, e) => (newest === null || e.date > newest ? e.date : newest),
		null,
	);
	const highlighted = entries
		.filter((e) => e.highlight)
		.sort((a, b) => (a.date === b.date ? 0 : a.date > b.date ? -1 : 1));
	const release = entries.filter((e) => e.date === newestDate);
	const tiles = (highlighted.length > 0 ? highlighted : release).slice(0, MAX_TILES);
	const alsoNew = entries.filter((e) => !tiles.includes(e));
	return { tiles, alsoNew, newestDate };
}
