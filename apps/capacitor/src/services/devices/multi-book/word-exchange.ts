import { FIRST_CONTENT_REV, translatorBetweenRevisions, WordIndex } from "@lesefluss/core";
import type { DeviceBookRevision } from "../../db/queries/device-book-revisions";

// App and device tokenize independently; their word counts drift by a small
// fraction (firmware Latin8 normalization, our TS approximation table, etc.).
// Scaling word positions proportionally between the two streams of the same
// text keeps the on-screen position visually aligned to within rounding error,
// without either side needing a byte-perfect tokenizer mirror.
export function scaleWord(word: number, fromCount: number, toCount: number): number {
	if (fromCount <= 0 || toCount <= 0 || fromCount === toCount) return word;
	return Math.round((word * toCount) / fromCount);
}

export type WordExchange = {
	toApp: (deviceWord: number) => number;
	toDevice: (appWord: number) => number;
};

/**
 * How a multi-book device's word numbers for a book meet the app's. A copy of
 * the book's current text scales by the two word counts; an older one goes
 * through the maps kept since it was sent, never scaled across revisions. Null
 * when its words cannot be placed: no record of the revision it holds while
 * the book is past its first, or no index or map on the way.
 * `deviceWords` is the device's own count of its copy.
 */
export function multiBookWordExchange(
	sent: DeviceBookRevision | null,
	book: { contentRev: number; wordCount: number },
	deviceWords: number | null,
): WordExchange | null {
	const heldRev = sent?.contentRev ?? FIRST_CONTENT_REV;
	if (!sent && book.contentRev !== FIRST_CONTENT_REV) return null;
	if (heldRev === book.contentRev) return scaled(book.wordCount, deviceWords);
	if (!sent?.wordIndex || heldRev > book.contentRev) return null;
	if (sent.maps.length !== book.contentRev - heldRev) return null;
	const heldWords = WordIndex.deserialize(sent.wordIndex, "").wordCount;
	if (heldWords === 0) return null;
	const mapsByRev = new Map(sent.maps.map((runs, i) => [heldRev + i + 1, runs]));
	const forward = translatorBetweenRevisions(mapsByRev, heldRev, book.contentRev);
	const back = translatorBetweenRevisions(mapsByRev, book.contentRev, heldRev);
	if (!forward || !back) return null;
	const copy = scaled(heldWords, deviceWords);
	return {
		toApp: (deviceWord) => forward(copy.toApp(deviceWord)).position,
		toDevice: (appWord) => copy.toDevice(back(appWord).position),
	};
}

function scaled(appWords: number, deviceWords: number | null): WordExchange {
	const count = deviceWords ?? appWords;
	return {
		toApp: (w) => scaleWord(w, count, appWords),
		toDevice: (w) => scaleWord(w, appWords, count),
	};
}
