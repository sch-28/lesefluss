import { type BookModel, type Section, wordAtOrAfterChar } from "../model/book-model";
import { canonicalTextNodes } from "./render-invariant";

/**
 * Maps text offsets to DOM positions in one rendered section and back. Built
 * once per rendered section; valid while the section's DOM is unchanged.
 */
export class SectionTextMap {
	private readonly nodes: Text[];
	private readonly starts: number[];

	constructor(
		private readonly model: BookModel,
		readonly section: Section,
		root: Element,
	) {
		this.nodes = canonicalTextNodes(root);
		this.starts = [];
		let offset: number = section.start;
		for (const node of this.nodes) {
			this.starts.push(offset);
			offset += node.data.length;
		}
	}

	/** The DOM position of text offset `char`, or null outside the section. */
	pointAt(char: number): { node: Text; offset: number } | null {
		if (char < this.section.start || char > this.section.end || this.nodes.length === 0)
			return null;
		let lo = 0;
		let hi = this.nodes.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (this.starts[mid] <= char) lo = mid;
			else hi = mid - 1;
		}
		const node = this.nodes[lo];
		return { node, offset: Math.min(char - this.starts[lo], node.data.length) };
	}

	/** A Range over word `word`, or null when the word is not in this section. */
	wordRange(word: number): Range | null {
		const { wordChars } = this.model;
		if (word < this.section.startWord || word >= this.section.endWord) return null;
		const start = wordChars[word];
		const end = this.wordEnd(word);
		const from = this.pointAt(start);
		const to = this.pointAt(end);
		if (!from || !to) return null;
		const range = from.node.ownerDocument.createRange();
		range.setStart(from.node, from.offset);
		range.setEnd(to.node, to.offset);
		return range;
	}

	/** The text offset of a DOM position inside a canonical text node, or null. */
	charAt(node: Node, offset: number): number | null {
		const index = this.nodes.indexOf(node as Text);
		return index < 0 ? null : this.starts[index] + offset;
	}

	/** The word at or after a DOM position, as from a caret hit test. */
	wordAt(node: Node, offset: number): number | null {
		const char = this.charAt(node, offset);
		if (char === null) return null;
		const { wordChars } = this.model;
		const next = wordAtOrAfterChar(wordChars, char + 1);
		const word = next - 1;
		if (word < 0) return next;
		return char < this.wordEnd(word) ? word : next;
	}

	/** A word ends at whitespace or where the tokenizer starts the next word, as at an em dash. */
	private wordEnd(word: number): number {
		const { wordChars, text } = this.model;
		const limit = word + 1 < wordChars.length ? wordChars[word + 1] : text.length;
		let end = wordChars[word];
		while (end < limit && !/\s/.test(text[end])) end++;
		return end;
	}
}
