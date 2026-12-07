import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../monochrome.css"), "utf8");
const coarseBlocks = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map(
	(m) => m[1],
);

describe("touch screens (LESE-372)", () => {
	it("keeps the page slider's ends 32px further in than the bar's padding, out of Android's back gesture", () => {
		const block = coarseBlocks.find((b) => b.includes(".reader-page-bar-row"));
		expect(block).toContain("width: calc(100% - 64px)");
	});

	it("takes no gutter for a scrollbar, so a row's highlight reaches the edge", () => {
		const block = coarseBlocks.find((b) => b.includes("*:focus-within"));
		expect(block).toContain("*:hover");
		expect(block).toContain("scrollbar-width: auto");
		expect(block).toContain("scrollbar-color: auto");
		expect(css, "the classic webkit bar is for mice only").not.toMatch(/^::-webkit-scrollbar/m);
		expect(css).toMatch(/@media \(pointer: fine\) \{\n\t::-webkit-scrollbar \{/);
	});
});
