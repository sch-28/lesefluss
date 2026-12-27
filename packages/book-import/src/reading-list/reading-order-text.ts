import { COLLECTION_ENTRY_TITLE_MAX, COLLECTION_NAME_MAX } from "@lesefluss/core";
import {
	READING_LIST_MAX_BYTES,
	READING_LIST_MAX_ENTRIES,
	type ReadingListEntry,
	ReadingListError,
} from "./cbl";
import { issueNumberValue, parseIssueLine, splitSeriesName } from "./comic-issues";

export type UnparsedLine = { lineNo: number; text: string };

/** A reading order read from text: its entries in order, and the lines that named no issue. */
export type ReadingOrderText = {
	name: string;
	entries: ReadingListEntry[];
	unparsed: UnparsedLine[];
};

const LIST_MARKER = /^\s*(?:[-*•·]\s+|\d{1,4}[.)]\s+)/;
const EVENT_LINE =
	/^(?<name>[^#()]+?)\s*(?:\((?<year>\d{4})\)\s*)?\((?:event|arc)\)\s*(?:\(\d{4}\))?$/i;

/** Event entries carry no number, so they never link a book; they hold the event's place in the order. */
function eventEntry(line: string): ReadingListEntry | null {
	const match = EVENT_LINE.exec(line);
	const name = match?.groups ? splitSeriesName(match.groups.name) : null;
	if (!match?.groups || !name) return null;
	const year = match.groups.year ? ` (${match.groups.year})` : "";
	return {
		title: `${name.series}${year} (Event)`.slice(0, COLLECTION_ENTRY_TITLE_MAX),
		series: name.series,
		number: null,
		volume: null,
	};
}

function issueEntries(line: string): ReadingListEntry[] | null {
	const issue = parseIssueLine(line);
	if (!issue) return null;
	const name = issue.volume ? `${issue.series} Vol. ${issue.volume}` : issue.series;
	return issue.numbers.map((number) => ({
		title: `${name} #${number}`.slice(0, COLLECTION_ENTRY_TITLE_MAX),
		series: issue.series,
		number: issueNumberValue(number),
		volume: issue.volume,
	}));
}

/**
 * Parse a pasted reading order, one issue per line ("Avengers Vol. 5 #35",
 * "Avengers #1-3" for a run, "Infinity (Event)" for an event). Blank lines are
 * dropped; any other line that names no issue is listed in `unparsed`, so the
 * reader can see what will be left out.
 */
export function parseReadingOrderText(text: string, name = ""): ReadingOrderText {
	if (new TextEncoder().encode(text).byteLength > READING_LIST_MAX_BYTES)
		throw new ReadingListError("READING_LIST_TOO_LARGE");
	const entries: ReadingListEntry[] = [];
	const unparsed: UnparsedLine[] = [];
	const lines = text.split(/\r\n|\r|\n/);
	for (const [index, raw] of lines.entries()) {
		const line = raw.replace(LIST_MARKER, "").replace(/\s+/g, " ").trim();
		if (!line) continue;
		const found = issueEntries(line) ?? [eventEntry(line)].filter((entry) => entry !== null);
		if (found.length === 0) unparsed.push({ lineNo: index + 1, text: raw.trim() });
		else entries.push(...found);
		if (entries.length > READING_LIST_MAX_ENTRIES)
			throw new ReadingListError("READING_LIST_TOO_LARGE");
	}
	return {
		name: name.replace(/\s+/g, " ").trim().slice(0, COLLECTION_NAME_MAX) || "Reading list",
		entries,
		unparsed,
	};
}
