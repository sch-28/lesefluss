import { textOffset } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { block, markupOf, modelOf } from "../../dom/__tests__/fixture";
import { unwrapChunks, wrapChunks } from "../page-chunks";

const paragraphs = Array.from({ length: 6 }, (_, i) => `Para ${i} has five words.`);
const text = paragraphs.join("\n\n");

function rendered() {
	let at = 0;
	const blocks = paragraphs.map((p) => {
		const b = block("paragraph", { start: at, end: at + p.length });
		at += p.length + 2;
		return b;
	});
	const model = modelOf(
		text,
		markupOf({ blocks, chapters: [{ title: "One", start: textOffset(0) }] }),
	);
	return new BookRenderer(model).section(0);
}

describe("page chunks", () => {
	it("splits a section into chunks of about the target words and keeps every word's range", () => {
		const { el, textMap } = rendered();
		const before = textMap.wordRange(17)?.toString();
		const chunks = wrapChunks(el, textMap.section, 10);
		expect(chunks.map((c) => [c.startWord, c.endWord])).toEqual([
			[0, 10],
			[10, 20],
			[20, 30],
		]);
		expect(chunks.every((c) => c.el.parentElement === el)).toBe(true);
		expect(chunks[1].el.textContent).toContain("Para 2");
		expect(textMap.wordRange(17)?.toString()).toBe(before);
	});

	it("unwraps back to the section's own children", () => {
		const { el, textMap } = rendered();
		const html = el.innerHTML;
		unwrapChunks(el, wrapChunks(el, textMap.section, 10));
		expect(el.innerHTML).toBe(html);
	});
});
