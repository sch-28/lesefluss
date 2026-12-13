import { describe, expect, it } from "vitest";
import { PASSAGE_CHARS, splitPassages } from "../passages";

function joined(text: string, size?: number): string {
	return splitPassages(text, size)
		.map((p) => text.slice(p.start, p.start + p.length))
		.join("");
}

describe("splitPassages", () => {
	it("gives no passage for empty text and one for short text", () => {
		expect(splitPassages("")).toEqual([]);
		expect(splitPassages("Kurzer Text.")).toEqual([{ start: 0, length: 12 }]);
	});

	it("covers the whole text without gaps or overlaps", () => {
		const text = "Über die Brücke ging der Bär. ".repeat(500);
		const passages = splitPassages(text);
		expect(joined(text)).toBe(text);
		for (let i = 1; i < passages.length; i++) {
			const previous = passages[i - 1];
			expect(passages[i].start).toBe(previous.start + previous.length);
		}
		expect(passages.every((p) => p.length <= PASSAGE_CHARS)).toBe(true);
	});

	it("ends a passage after a space, so no word is split", () => {
		const text = "wort ".repeat(2000);
		for (const p of splitPassages(text).slice(0, -1)) {
			expect(text[p.start + p.length - 1]).toBe(" ");
		}
	});

	it("cuts a run without spaces hard, never inside a surrogate pair", () => {
		const text = "a".repeat(99) + "😀".repeat(200);
		const passages = splitPassages(text, 100);
		expect(joined(text, 100)).toBe(text);
		for (const p of passages) {
			const last = text.charCodeAt(p.start + p.length - 1);
			expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
		}
	});
});
