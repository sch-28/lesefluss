// @vitest-environment node
import { describe, expect, it } from "vitest";
import { lineOfWord } from "../pdf-lines";

const lines = [
	{ top: 0.1, bottom: 0.12, text: "Chapter four" },
	{ top: 0.2, bottom: 0.22, text: "Every value starts as a token." },
	{ top: 0.3, bottom: 0.32, text: "A token names a decision." },
];

describe("the line that holds a page's nth word", () => {
	it("counts words as the book does, line by line", () => {
		expect(lineOfWord(lines, 0, 1)).toBe(lines[0]);
		expect(lineOfWord(lines, 1, 1)).toBe(lines[0]);
		expect(lineOfWord(lines, 2, 1)).toBe(lines[1]);
		expect(lineOfWord(lines, 7, 1)).toBe(lines[1]);
		expect(lineOfWord(lines, 8, 1)).toBe(lines[2]);
	});

	it("counts a word hyphenated across lines once, as the import joins it", () => {
		const hyphenated = [
			{ top: 0.1, bottom: 0.12, text: "a long sen-" },
			{ top: 0.2, bottom: 0.22, text: "tence ends here" },
		];
		expect(lineOfWord(hyphenated, 2, 1)).toBe(hyphenated[0]);
		expect(lineOfWord(hyphenated, 3, 1)).toBe(hyphenated[1]);
		expect(lineOfWord(hyphenated, 4, 1)).toBe(hyphenated[1]);
		expect(lineOfWord(hyphenated, 5, 1)).toBeNull();
	});

	it("is none past the page's text", () => {
		expect(lineOfWord(lines, 13, 1)).toBeNull();
		expect(lineOfWord([], 0, 2)).toBeNull();
	});
});
