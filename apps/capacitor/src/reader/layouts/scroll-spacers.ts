import type { MountedSection } from "./layout";

export type Spacers = {
	count(): number;
	/** The section index the spacer next to the mounted text stands for, or null. */
	adjacent(): number | null;
	/** Swaps `section` for a box of its height: `next`, the section after it, stays where it was. */
	hold(section: MountedSection, next: MountedSection): void;
	/** Swaps the adjacent spacer back for its built section. */
	restore(section: MountedSection): void;
	clear(): void;
};

/**
 * Sections dropped above the screen while a scroll runs. A scrollTop write cancels a
 * running fling (LESE-381), so a box keeps their room until the scroll rests.
 */
export function createSpacers(doc: Document): Spacers {
	const held: { index: number; el: HTMLElement }[] = [];
	const topOf = (el: Element) => el.getBoundingClientRect().top;
	return {
		count: () => held.length,
		adjacent: () => held.at(-1)?.index ?? null,
		hold(section, next) {
			const before = topOf(next.el);
			const el = doc.createElement("div");
			el.className = "lf-spacer";
			const height = section.el.getBoundingClientRect().height;
			el.style.height = `${height}px`;
			section.el.replaceWith(el);
			// Margins collapse differently around a bare box: the measured drift corrects its height.
			const drift = topOf(next.el) - before;
			if (drift !== 0) el.style.height = `${Math.max(0, height - drift)}px`;
			held.push({ index: section.index, el });
		},
		restore(section) {
			held.pop()?.el.replaceWith(section.el);
		},
		clear() {
			for (const { el } of held.splice(0)) el.remove();
		},
	};
}
