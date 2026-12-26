import { describe, expect, it } from "vitest";
import { asHitJump, contextAbove } from "../jump-context";
import type { MountedSection } from "../layout";

/** Words 10-12 in a first paragraph, 13-15 in a second; 24 px lines. */
function sectionOf(startWord = 10) {
	const el = document.createElement("div");
	const words: Text[] = [];
	for (const text of [
		["one", "two", "three"],
		["four", "five", "six"],
	]) {
		const p = document.createElement("p");
		p.style.lineHeight = "24px";
		for (const word of text) {
			const span = document.createElement("span");
			const node = document.createTextNode(word);
			span.append(node);
			p.append(span);
			words.push(node);
		}
		el.append(p);
	}
	document.body.replaceChildren(el);
	return {
		index: 0,
		el,
		textMap: {
			section: { startWord, endWord: startWord + words.length },
			wordRange: (w: number) => {
				const node = words[w - startWord];
				return node ? ({ startContainer: node } as unknown as Range) : null;
			},
		},
	} as unknown as MountedSection;
}

const hitContext = (...args: Parameters<typeof contextAbove>) => {
	let px = -1;
	asHitJump(() => {
		px = contextAbove(...args);
	});
	return px;
};

describe("contextAbove (LESE-416.1)", () => {
	it("leaves one line above a jump into the middle of a paragraph", () => {
		const kept = { word: 14, offsetPx: 0, opening: true } as const;
		expect(hitContext(sectionOf(), kept, null)).toBe(24);
		expect(contextAbove(sectionOf(), kept, null), "a re-seek of the same jump keeps it").toBe(24);
	});

	it("keeps the top for a paragraph's first word and a section's first word", () => {
		expect(hitContext(sectionOf(), { word: 13, offsetPx: 0, opening: true }, null)).toBe(0);
		expect(hitContext(sectionOf(), { word: 10, offsetPx: 0, opening: true }, null)).toBe(0);
	});

	it("keeps the top when the jump shows the chapter's opening", () => {
		const opening = document.createElement("h2");
		expect(hitContext(sectionOf(), { word: 14, offsetPx: 0, opening: true }, opening)).toBe(0);
	});

	it("adds nothing to a place that is not a jump, so a restored line stays put", () => {
		expect(hitContext(sectionOf(), { word: 14, offsetPx: 0 }, null)).toBe(0);
	});

	it("adds nothing to any other jump: a highlight, a bookmark or a step keeps its word on top", () => {
		expect(contextAbove(sectionOf(), { word: 14, offsetPx: 0, opening: true }, null)).toBe(0);
	});
});
