import { type MountedSection, sectionHolding } from "../layouts/layout";

const BLOCK =
	"p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, figure, td, th, .lf-line, .lf-heading";

/** The block element holding `word`, when its section is mounted. */
export function blockOf(sections: readonly MountedSection[], word: number): HTMLElement | null {
	const el = sectionHolding(sections, word)?.textMap.wordRange(word)?.startContainer.parentElement;
	return el?.closest<HTMLElement>(BLOCK) ?? null;
}
