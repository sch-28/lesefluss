import type { TextOffset } from "./types";

export function textOffset(units: number): TextOffset {
	if (!Number.isSafeInteger(units) || units < 0)
		throw new RangeError(`not a text offset: ${units}`);
	return units as TextOffset;
}

/**
 * Whether a character can start at `offset`: not between the two halves of a
 * surrogate pair. A combining mark may still follow; the format does not
 * require grapheme boundaries.
 */
export function isTextOffsetBoundary(text: string, offset: number): boolean {
	if (offset <= 0 || offset >= text.length) return offset >= 0 && offset <= text.length;
	const before = text.charCodeAt(offset - 1);
	const after = text.charCodeAt(offset);
	return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}
