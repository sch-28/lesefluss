import { describe, expect, it } from "vitest";
import { type FontMetrics, layoutNote, type PlacedRun } from "../note-layout";

// Every character one unit wide at size 1; `has` says which characters a font draws.
const font = (has: RegExp): FontMetrics => ({
	hasGlyph: (code) => has.test(String.fromCodePoint(code)),
	widthOf: (text, size) => Array.from(text).length * size,
});
const latin = font(/[\p{Script=Latin}\p{Script=Common}]/u);
const hebrew = font(/[\p{Script=Hebrew}\s]/u);
const han = font(/[\p{Script=Han}，。]/u);

const lineText = (line: PlacedRun[]) => line.map((run) => run.text).join("");

describe("layoutNote", () => {
	it("wraps at spaces, keeping a hard line break and hanging trailing spaces", () => {
		const lines = layoutNote("one two three\nfour", [latin], 1, 8);
		expect(lines.map(lineText)).toEqual(["one two", "three", "four"]);
	});

	it("fits a word exactly as wide as the box on one line", () => {
		expect(layoutNote("abcd efgh", [latin], 1, 4).map(lineText)).toEqual(["abcd", "efgh"]);
	});

	it("breaks a word wider than the box anywhere", () => {
		expect(layoutNote("abcdefghij", [latin], 1, 4).map(lineText)).toEqual(["abcd", "efgh", "ij"]);
	});

	it("never starts a line with a combining mark when it breaks a long word", () => {
		expect(layoutNote("abcd\u0301ef", [latin], 1, 4).map(lineText)).toEqual(["abcd\u0301", "ef"]);
	});

	it("breaks Chinese between any two characters", () => {
		expect(layoutNote("你好世界你好", [latin, han], 1, 4).map(lineText)).toEqual([
			"你好世界",
			"你好",
		]);
	});

	it("puts each character in the first font that has it, placed left to right", () => {
		const [line] = layoutNote("ab 你好", [latin, han], 2, 100);
		expect(line).toEqual([
			{ font: 0, text: "ab ", x: 0, width: 6 },
			{ font: 1, text: "你好", x: 6, width: 4 },
		]);
	});

	it("draws a right-to-left run's pieces in reverse order inside a left-to-right line", () => {
		const [line] = layoutNote("go שלום עולם end", [latin, hebrew], 1, 100);
		expect(line.map((run) => run.text)).toEqual(["go ", "שלום עולם", " ", "end"]);
		expect(line.map((run) => run.x)).toEqual([0, 3, 12, 13]);
	});

	it("reverses the order of different fonts' pieces within one right-to-left run", () => {
		const arabic = font(/[\p{Script=Arabic}\s]/u);
		const [line] = layoutNote("שלום مرحبا", [latin, hebrew, arabic], 1, 100);
		expect(line.map((run) => run.text)).toEqual(["مرحبا", "שלום "]);
		expect(line.map((run) => run.font)).toEqual([2, 1]);
	});

	it("keeps a blank line", () => {
		expect(layoutNote("a\n\nb", [latin], 1, 10).map(lineText)).toEqual(["a", "", "b"]);
	});
});
