import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { textOffset } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { block, markupOf, modelOf } from "../../dom/__tests__/fixture";
import { styleChunk, unwrapChunks, wrapChunks } from "../page-chunks";
import { pageGeometry } from "../page-geometry";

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

	it("caps a figure under the page height, so a tall one is never cut off", () => {
		const el = document.createElement("div");
		styleChunk(el, pageGeometry(400, 16), 700);
		expect(el.style.getPropertyValue("--lf-page-height")).toBe("700px");
		const css = readFileSync(resolve(import.meta.dirname, "../../dom/reader.css"), "utf8");
		const rule = css.match(/\.lf-image \{[^}]*\}/)?.[0] ?? "";
		expect(rule).toContain("max-height: calc(var(--lf-page-height");
		expect(rule).toContain("object-fit: contain");
	});
});
