import { type MountedSection, sectionHolding } from "../layouts/layout";

/** The innermost rendered block holding `word` (each carries its first word), when its section is mounted. */
export function blockOf(sections: readonly MountedSection[], word: number): HTMLElement | null {
	const el = sectionHolding(sections, word)?.textMap.wordRange(word)?.startContainer.parentElement;
	return el?.closest<HTMLElement>("[data-w]:not(.lf-section, span)") ?? null;
}
