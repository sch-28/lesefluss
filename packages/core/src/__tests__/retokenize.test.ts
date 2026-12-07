import { describe, expect, it } from "vitest";
import { translateWordPosition } from "../book-revisions";
import { retokenizeMap } from "../retokenize";
import { WordIndex } from "../word-index";

function wordsOf(text: string, version: 1 | 2): string[] {
	return WordIndex.build(text, version)
		.listEntries()
		.map((e) => e.word);
}

/** Each old word lands on the new word that starts where it does, or holds its first character. */
function landings(text: string): [string, string][] {
	const before = wordsOf(text, 1);
	const after = wordsOf(text, 2);
	return before.map((word, i) => {
		const { position, exact } = translateWordPosition(retokenizeMap(text).runs, i);
		return [word, exact ? (after[position] as string) : "(snapped)"];
	});
}

describe("retokenizeMap", () => {
	it("maps a text both tokenizers count alike onto itself", () => {
		const text = "Hello world, this is “curly” naïve café ½.";
		expect(retokenizeMap(text)).toEqual({
			runs: [{ from: 0, to: 0, length: wordsOf(text, 1).length }],
			wordsBefore: 8,
			wordsAfter: 8,
			missing: 0,
		});
	});

	it("counts the symbols version 1 dropped and keeps every other word on its own", () => {
		const text = "a # b & c = d 100% x+y";
		const map = retokenizeMap(text);
		expect(map.missing).toBe(3);
		expect(landings(text)).toEqual([
			["a", "a"],
			["b", "b"],
			["c", "c"],
			["d", "d"],
			["100%", "100%"],
			["x+y", "x+y"],
		]);
	});

	it("maps a mostly Cyrillic text the aligner cannot match", () => {
		const text = `${"Он сказал: ".repeat(300)}Hello! ${"И ушёл. ".repeat(300)}The end.`;
		const map = retokenizeMap(text);
		expect(map.wordsBefore).toBe(3);
		expect(map.missing).toBe(map.wordsAfter - 3);
		expect(landings(text)).toEqual([
			["Hello!", "Hello!"],
			["The", "The"],
			["end.", "end."],
		]);
	});

	it("maps around ideographs, one new word each", () => {
		const text = "我爱你 and 東京 tower";
		expect(retokenizeMap(text).missing).toBe(5);
		expect(landings(text)).toEqual([
			["and", "and"],
			["tower", "tower"],
		]);
	});

	it("maps a word version 1 folded to the word version 2 keeps whole", () => {
		const text = "abcПdef next";
		expect(landings(text)).toEqual([
			["abcdef", "abcПdef"],
			["next", "next"],
		]);
		expect(retokenizeMap(text).missing).toBe(0);
	});

	it("keeps the runs ascending and inside both counts", () => {
		const text = "Слово one, два # two; 三 three & ещё four. ".repeat(50);
		const { runs, wordsBefore, wordsAfter } = retokenizeMap(text);
		let from = 0;
		let to = 0;
		for (const run of runs) {
			expect(run.from).toBeGreaterThanOrEqual(from);
			expect(run.to).toBeGreaterThanOrEqual(to);
			from = run.from + run.length;
			to = run.to + run.length;
		}
		expect(from).toBe(wordsBefore);
		expect(to).toBeLessThanOrEqual(wordsAfter);
	});

	it("does not count a legacy heading line's # marker as missing, but a # in the text", () => {
		const text = "# One\n\n## Two\n\nIssue 4 here, not # a heading.";
		const map = retokenizeMap(text);
		expect(map.wordsAfter - map.wordsBefore).toBe(3);
		expect(map.missing).toBe(1);
		expect(landings(text).map(([before, after]) => before === after)).not.toContain(false);
	});

	it("does not count a word version 2 only splits off one version 1 kept", () => {
		const text = "He said.“Yes” and left. See the end.(see note)";
		const map = retokenizeMap(text);
		expect(map.wordsAfter).toBeGreaterThan(map.wordsBefore);
		expect(map.missing).toBe(0);
	});

	it("counts dropped words glued to a kept one", () => {
		expect(retokenizeMap("x東京y").missing).toBe(2);
		expect(retokenizeMap("2023年 word—Москва").missing).toBe(2);
		expect(retokenizeMap("私はLeseflussが好きです。").missing).toBe(
			retokenizeMap("私はLeseflussが好きです。").wordsAfter - 1,
		);
	});

	it("leaves out a version 1 word whose version 2 word is already taken, the runs staying ascending", () => {
		const text = "Paris-Москва... and more";
		const { runs, wordsBefore } = retokenizeMap(text);
		const covered = runs.reduce((sum, run) => sum + run.length, 0);
		expect(covered).toBeLessThan(wordsBefore);
		for (let k = 1; k < runs.length; k++) {
			const prev = runs[k - 1] as (typeof runs)[number];
			const run = runs[k] as (typeof runs)[number];
			expect(run.from).toBeGreaterThanOrEqual(prev.from + prev.length);
			expect(run.to).toBeGreaterThanOrEqual(prev.to + prev.length);
		}
		const landed = landings(text);
		expect(landed[landed.length - 1]).toEqual(["more", "more"]);
	});

	it("maps nothing for an empty text", () => {
		expect(retokenizeMap("")).toEqual({ runs: [], wordsBefore: 0, wordsAfter: 0, missing: 0 });
	});
});
