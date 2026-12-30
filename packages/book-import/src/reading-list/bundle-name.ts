import {
	comicSeriesKey,
	type IssueKey,
	issueKeysOf,
	parseIssueLine,
	parseIssueNumbers,
	splitSeriesName,
	trimTrailingSeparators,
} from "./comic-issues";

/** A limited series a bundle holds whole, its name giving no issue numbers ("Thanos Rising (2013)"). */
export type WholeSeriesKey = {
	seriesKey: string;
	series: string;
	volume: string | null;
	year: number | null;
};

export type EventKey = { eventKey: string; title: string; year: number | null };

export type BundleName = {
	/** The listing's `NNN. ` prefix: the bundle's place in its own part, not in a reading order. */
	order: number | null;
	title: string;
	kind: "issues" | "event";
	issues: IssueKey[];
	wholeSeries: WholeSeriesKey[];
	event: EventKey | null;
	/** Pieces of the name that named no series or issues, kept to show what was skipped. */
	unparsed: string[];
};

type Part = {
	raw: string;
	series: string;
	volume: string | null;
	numbers: string[];
	year: number | null;
};

const YEAR_MARK = "\uE000";
const EVENT_TAG = /\((?:Event|Arc)\)/i;
const ORDER_PREFIX = /^(\d{1,4})\.\s+/;
/** File names stop at 255 bytes; the cap keeps the segment split's backtracking small. */
const NAME_MAX = 512;

/** "(F)-001" is a split archive's part number; "#570-578" is a range and stays. */
function stem(path: string): string {
	return path
		.slice(path.lastIndexOf("/") + 1)
		.slice(0, NAME_MAX)
		.replace(/\.[a-z0-9]{2,4}$/i, "")
		.replace(/\)\s*-\d{3}$/, ")")
		.trim();
}

/** Years become marks that survive the split; every other tag ("(Digital)", "(TPB0") goes. */
function withYearMarks(name: string): string {
	return name
		.replace(/\s{3,}/g, " + ")
		.replace(/\((\d{4})(?:[-–]\d{2,4})?\)/g, `${YEAR_MARK}$1${YEAR_MARK}`)
		.replace(/\([^()]*\)/g, " ")
		.replace(/\([^()]*$/, " ")
		.replace(/[()]/g, " ");
}

function firstYear(name: string): number | null {
	const year = /\((\d{4})(?:[-–]\d{2,4})?\)/.exec(name)?.[1];
	return year ? Number(year) : null;
}

const SEGMENT_SPLIT = /(\s*,\s+|\s*,(?=\p{L})|\s+\+\s+)/u;
const COMPANION = /^(Annual|Annaul|Special)\s*#\s*(.+)$/i;

function segmentsOf(name: string): { text: string; year: number | null; joiner: string }[] {
	const pieces = withYearMarks(name).split(SEGMENT_SPLIT);
	const segments: { text: string; year: number | null; joiner: string }[] = [];
	for (let i = 0; i < pieces.length; i += 2) {
		const piece = pieces[i];
		const years = [...piece.matchAll(/\uE000(\d{4})\uE000/g)].map((m) => Number(m[1]));
		const text = trimTrailingSeparators(
			piece
				.replace(/\uE000\d{4}\uE000/g, " ")
				.replace(/\s+/g, " ")
				.trim(),
		).trim();
		if (!text && !years.length) continue;
		segments.push({
			text,
			year: years.length ? years[years.length - 1] : null,
			joiner: pieces[i + 1] ?? "",
		});
	}
	return segments;
}

function numberedPart(raw: string, year: number | null): Part | null {
	const match = /^(.+?)\s*#\s*(.+)$/.exec(raw);
	if (!match) return null;
	const name = splitSeriesName(match[1]);
	const numbers = parseIssueNumbers(match[2]);
	return name && numbers ? { raw, ...name, numbers, year } : null;
}

function partsOf(name: string, unparsed: string[]): Part[] {
	const parts: Part[] = [];
	const segments = segmentsOf(name);
	for (let i = 0; i < segments.length; i++) {
		const { text, year } = segments[i];
		const previous = parts[parts.length - 1];

		if (year !== null) {
			for (let k = parts.length - 1; k >= 0 && parts[k].year === null; k--) parts[k].year = year;
		}
		if (!text) continue;

		// "Avengers, Thor #1": a lone word with nothing of its own belongs to what follows.
		const next = segments[i + 1];
		if (next && year === null && !text.includes("#") && !/\s/.test(text) && next.text) {
			segments[i + 1] = { ...next, text: `${text}${segments[i].joiner}${next.text}` };
			continue;
		}

		if (text.startsWith("#")) {
			const numbers = parseIssueNumbers(text.slice(1));
			if (!numbers || !previous) {
				unparsed.push(text);
				continue;
			}
			if (previous.numbers.length) previous.numbers.push(...numbers);
			else
				for (let k = parts.length - 1; k >= 0 && !parts[k].numbers.length; k--)
					parts[k].numbers = [...numbers];
			continue;
		}

		if (/^A\.?K\.?A\.?\s/i.test(text) && previous && !previous.numbers.length) {
			const merged = `${previous.raw}, ${text}`;
			const part = text.includes("#") ? numberedPart(merged, previous.year ?? year) : null;
			const name = part ? null : splitSeriesName(merged);
			if (part || name) {
				parts[parts.length - 1] = part ?? { ...previous, ...name, raw: merged };
				continue;
			}
		}

		const companion = COMPANION.exec(text);
		if (companion && previous) {
			const numbers = parseIssueNumbers(companion[2]);
			if (numbers) {
				const kind = /^special$/i.test(companion[1]) ? "Special" : "Annual";
				parts.push({
					raw: text,
					series: `${previous.series} ${kind}`,
					volume: previous.volume,
					numbers,
					year: year ?? previous.year,
				});
				continue;
			}
		}

		if (text.includes("#")) {
			const part = numberedPart(text, year);
			if (part) parts.push(part);
			else unparsed.push(text);
			continue;
		}

		const whole = splitSeriesName(text);
		if (whole) parts.push({ raw: text, ...whole, numbers: [], year });
		else unparsed.push(text);
	}
	return parts;
}

/**
 * The issues a comic bundle's file name names, from names like
 * "016. Avengers Vol. 5 #5-9, New Avengers Vol. 3 #4-6, (2013) (Digital) (TPB).cbz".
 * A year tag is the volume's start year and applies to every series before it
 * that has none. An (Event) or (Arc) bundle names no issues: they come from its
 * sibling list (`eventList`, one issue per line) when there is one.
 */
export function parseBundleName(fileName: string, eventList?: string): BundleName {
	const base = stem(fileName);
	const order = ORDER_PREFIX.exec(base);
	const rest = order ? base.slice(order[0].length) : base;
	const title = rest.replace(/\s+/g, " ").trim();
	const unparsed: string[] = [];

	if (EVENT_TAG.test(rest)) {
		const eventTitle = title.slice(0, title.indexOf("(")).trim();
		const eventKey = comicSeriesKey(eventTitle);
		return {
			order: order ? Number(order[1]) : null,
			title,
			kind: "event",
			issues: eventList ? issuesOfList(eventList) : [],
			wholeSeries: [],
			event: eventKey ? { eventKey, title: eventTitle, year: firstYear(rest) } : null,
			unparsed: eventKey ? [] : [title],
		};
	}

	const parts = partsOf(rest, unparsed);
	const issues: IssueKey[] = [];
	const wholeSeries: WholeSeriesKey[] = [];
	for (const part of parts) {
		if (part.numbers.length) {
			issues.push(...issueKeysOf(part));
			continue;
		}
		const seriesKey = comicSeriesKey(part.series);
		if (seriesKey) {
			wholeSeries.push({ seriesKey, series: part.series, volume: part.volume, year: part.year });
		}
	}
	return {
		order: order ? Number(order[1]) : null,
		title,
		kind: "issues",
		issues,
		wholeSeries,
		event: null,
		unparsed,
	};
}

/** The issues of an event's reading list, one issue line each; prose and blank lines are skipped. */
export function issuesOfList(text: string): IssueKey[] {
	return text.split(/\r?\n/).flatMap((line) => {
		const issue = parseIssueLine(line);
		return issue ? issueKeysOf(issue) : [];
	});
}

/** Title and start year of a bundle or list: "097. Infinity (Event) (Digital).cbz" and "004. Infinity.txt" share one. */
export function bundleTitleKey(path: string): { key: string; year: number | null } | null {
	const base = stem(path).replace(ORDER_PREFIX, "");
	const key = comicSeriesKey(base.replace(/\([^()]*\)?/g, " "));
	return key ? { key, year: firstYear(base) } : null;
}

/**
 * The reading list beside an event bundle: same folder and title, whatever its
 * number. A year tells two lists apart only when both name one.
 */
export function findEventList(bundlePath: string, listPaths: readonly string[]): string | null {
	const folder = bundlePath.slice(0, bundlePath.lastIndexOf("/") + 1);
	const bundle = bundleTitleKey(bundlePath);
	if (!bundle) return null;
	return (
		listPaths.find((path) => {
			if (path.slice(0, path.lastIndexOf("/") + 1) !== folder) return false;
			const list = bundleTitleKey(path);
			return (
				list?.key === bundle.key &&
				(list.year === null || bundle.year === null || list.year === bundle.year)
			);
		}) ?? null
	);
}
