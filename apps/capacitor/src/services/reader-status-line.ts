import { DEFAULT_SETTINGS, READER_STATUS_ITEMS, type ReaderStatusItem } from "@lesefluss/core";
import type { Settings } from "@/services/db/schema";

export type StatusLineSettings = { isOn: boolean; items: ReaderStatusItem[] };

/** Narrows the stored list; unknown names (a newer client's) drop, and an empty list reads as the default. */
export function statusLineFor(
	settings: Pick<Settings, "readerStatusLine" | "readerStatusItems"> | undefined,
): StatusLineSettings {
	const stored = (settings?.readerStatusItems ?? DEFAULT_SETTINGS.READER_STATUS_ITEMS).split(",");
	const items = READER_STATUS_ITEMS.filter((item) => stored.includes(item));
	return {
		isOn: settings?.readerStatusLine ?? DEFAULT_SETTINGS.READER_STATUS_LINE,
		items: items.length > 0 ? items : statusLineFor(undefined).items,
	};
}

/** The stored list with `item` on or off; the last item stays, so the line never shows nothing. */
export function withStatusItem(
	items: readonly ReaderStatusItem[],
	item: ReaderStatusItem,
	isOn: boolean,
): string {
	const next = READER_STATUS_ITEMS.filter((i) => (i === item ? isOn : items.includes(i)));
	return (next.length > 0 ? next : items).join(",");
}
