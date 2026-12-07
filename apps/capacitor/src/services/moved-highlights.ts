import { errorMessage, reportEvent } from "./telemetry";

/**
 * Highlights a book revision moved whose text was not found again. Each is
 * kept with the range it was left at, so a highlight the user moves or resizes
 * afterwards no longer counts as moved, with no extra write on that path.
 */
const KEY = "lesefluss:moved-highlights";

export const MOVED_LABEL = "Text changed in a book update";

type Range = { startWord: number; endWord: number };
type Moved = Record<string, string>;

const rangeKey = (r: Range) => `${r.startWord}-${r.endWord}`;

function read(): Moved {
	try {
		const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
		return parsed && typeof parsed === "object" ? (parsed as Moved) : {};
	} catch {
		return {};
	}
}

/**
 * Records the outcome of a re-find: `lost` ids are marked, `found` ids are
 * cleared, and a marked highlight a later revision only `shifted` keeps its mark.
 */
export function recordRefind(
	lost: (Range & { id: string })[],
	foundIds: string[],
	shifted: { id: string; from: Range; to: Range }[] = [],
): void {
	if (lost.length === 0 && foundIds.length === 0 && shifted.length === 0) return;
	const moved = read();
	const carried = shifted.filter((h) => moved[h.id] === rangeKey(h.from));
	if (lost.length === 0 && foundIds.length === 0 && carried.length === 0) return;
	for (const h of carried) moved[h.id] = rangeKey(h.to);
	for (const h of lost) moved[h.id] = rangeKey(h);
	for (const id of foundIds) delete moved[id];
	try {
		localStorage.setItem(KEY, JSON.stringify(moved));
	} catch (err) {
		reportEvent("localstorage_unavailable", { message: errorMessage(err) });
	}
}

export function movedHighlightIds(list: readonly (Range & { id: string })[]): Set<string> {
	const moved = read();
	return new Set(list.filter((h) => moved[h.id] === rangeKey(h)).map((h) => h.id));
}
