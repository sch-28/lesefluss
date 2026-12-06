import type { KeptWord } from "../position/controller";
import { firstWordWhere, lineRectOf, type MountedSection } from "./layout";

/** The first word in `section` whose line is at least half below `y`. */
const firstBelow = (section: MountedSection, y: number) => {
	const { startWord, endWord } = section.textMap.section;
	return firstWordWhere(startWord, endWord, (w) => {
		const rect = lineRectOf(section, w);
		return !rect || rect.top + rect.height / 2 >= y;
	});
};

/** The first mounted word whose line is at least half below `top`, and its line's offset from it. */
export function sampleAt(mounted: MountedSection[], top: number): KeptWord | null {
	for (const section of mounted) {
		if (section.el.getBoundingClientRect().bottom <= top) continue;
		const word = firstBelow(section, top);
		const rect = word < section.textMap.section.endWord ? lineRectOf(section, word) : null;
		if (rect) return { word, offsetPx: rect.top - top };
	}
	return null;
}

/** The words with their lines between `top` and `bottom`; `end` is exclusive. */
export function wordsBetween(mounted: MountedSection[], top: number, bottom: number) {
	const first = sampleAt(mounted, top);
	if (!first) return null;
	let end = first.word + 1;
	for (const section of mounted) {
		if (section.el.getBoundingClientRect().top >= bottom) break;
		end = Math.max(end, firstBelow(section, bottom));
	}
	return { start: first.word, end };
}
