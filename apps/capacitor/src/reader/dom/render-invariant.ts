import type { Section } from "../model/book-model";

/** The section's canonical text as rendered: every text node outside a `data-nc` subtree, in order. */
export function canonicalTextNodes(root: Element): Text[] {
	const nodes: Text[] = [];
	const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.parentElement?.closest("[data-nc]")) nodes.push(node as Text);
	}
	return nodes;
}

export function renderedCanonicalText(root: Element): string {
	return canonicalTextNodes(root)
		.map((n) => n.data)
		.join("");
}

/**
 * The render invariant: a section's DOM text, minus non-canonical nodes, is
 * its slice of the canonical text. Word lookup by text offset depends on it.
 */
export function assertRenderInvariant(root: Element, text: string, section: Section): void {
	const rendered = renderedCanonicalText(root);
	const expected = text.slice(section.start, section.end);
	if (rendered === expected) return;
	let at = 0;
	while (at < rendered.length && rendered[at] === expected[at]) at++;
	throw new Error(
		`Render invariant broken in section ${section.index} at offset ${section.start + at}: ` +
			`expected ${JSON.stringify(expected.slice(at, at + 40))}, ` +
			`rendered ${JSON.stringify(rendered.slice(at, at + 40))}`,
	);
}
