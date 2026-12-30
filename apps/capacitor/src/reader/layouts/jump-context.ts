import type { KeptWord } from "../position/controller";
import type { MountedSection } from "./layout";

let isHitJump = false;
const hitJumps = new WeakSet<KeptWord>();

/** Runs `jump`, a synchronous jump to a search hit, whose word then keeps a line of context above. */
export function asHitJump(jump: () => void) {
	isHitJump = true;
	try {
		jump();
	} finally {
		isHitJump = false;
	}
}

/**
 * The room a search hit's jump into the middle of a paragraph leaves above `kept`'s line: one line,
 * so the line before it shows as context (LESE-416.1). A paragraph's first word, or a jump that
 * shows its chapter title or leading content (`opening`), keeps the top; so does any other jump.
 */
export function contextAbove(section: MountedSection, kept: KeptWord, opening: Element | null) {
	if (isHitJump && kept.opening) hitJumps.add(kept);
	const { word } = kept;
	if (!hitJumps.has(kept) || opening || word <= section.textMap.section.startWord) return 0;
	let block: Node | null = section.textMap.wordRange(word)?.startContainer ?? null;
	while (block && block.parentNode !== section.el) block = block.parentNode;
	const before = section.textMap.wordRange(word - 1)?.startContainer;
	if (!(block instanceof Element) || !before || !block.contains(before)) return 0;
	const lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight);
	return Number.isFinite(lineHeight) ? lineHeight : 0;
}
