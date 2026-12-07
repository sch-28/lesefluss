import { translateThroughRevisions, WordIndex, type WordPosition, wordPos } from "@lesefluss/core";
import type { DeviceBookRevision } from "../../db/queries/device-book-revisions";

/**
 * The word of the book's revision `currentRev` that a byte offset into the
 * held revision's text points at; null when the row lacks that revision's
 * index or a map on the way.
 */
export function heldByteToCurrentWord(
	sent: DeviceBookRevision,
	currentRev: number,
	byteOffset: number,
): WordPosition | null {
	if (!sent.wordIndex || sent.maps.length !== currentRev - sent.contentRev) return null;
	const held = WordIndex.deserialize(sent.wordIndex, "");
	if (held.wordCount === 0) return null;
	const steps = sent.maps.map((runs) => ({ runs }));
	return wordPos(translateThroughRevisions(steps, held.wordOf(byteOffset)).position);
}
