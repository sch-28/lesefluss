import type { KeptWord } from "../position/controller";
import type { MountedSection } from "./layout";

export { contextAbove } from "./jump-context";

/**
 * What a jump to `word` shows above it: the section's leading content (a title image, a figure)
 * when `word` is its first, else the chapter title the renderer adds above the block `word`
 * starts. Neither holds a word, so a jump to the chapter shows it as the heading item (§17 C2).
 */
export function openingAbove(section: MountedSection, word: number): Element | null {
	if (word === section.textMap.section.startWord) {
		for (const child of section.el.children)
			if (!child.classList.contains("lf-alt-hidden")) return child;
	}
	let block = section.textMap.wordRange(word)?.startContainer ?? null;
	while (block && block.parentNode !== section.el) block = block.parentNode;
	const title = block instanceof Element ? block.previousElementSibling : null;
	if (!block || !title?.classList.contains("lf-chapter-title")) return null;
	const before = word > section.textMap.section.startWord && section.textMap.wordRange(word - 1);
	return before && block.contains(before.startContainer) ? null : title;
}

/** Per jump, not per layout: a reopen into the held session lays the book out anew. */
const insets = new WeakMap<KeptWord, number>();

/**
 * The inset of each jump, read at its first aim and kept for its re-aims: a relayout after the
 * chrome over the view left (Read here ends the browse strip), or a reopen into the held session,
 * must not move the text by its height.
 */
export function insetPerJump(read?: () => number): (kept: KeptWord) => number {
	return (kept) => {
		if (!kept.opening) return 0;
		if (!insets.has(kept)) insets.set(kept, read?.() ?? 0);
		return insets.get(kept) ?? 0;
	};
}
