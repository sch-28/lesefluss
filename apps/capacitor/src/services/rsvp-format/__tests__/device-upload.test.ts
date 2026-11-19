import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { buildDeviceUpload, parseStoredChapters } from "../device-upload";
import { parseRsvpV2 } from "../parser";

const byteLen = (s: string) => new TextEncoder().encode(s).length;

describe("buildDeviceUpload", () => {
	it("ships the stored chapters at their stored word indices", () => {
		const content = "# One\n\nAlpha beta.\n\n# Two\n\nGamma delta epsilon.\n\n# Three\n\nZeta.";
		const wi = WordIndex.build(content);
		const words = wi.listEntries().map((e) => e.word);
		const stored = [
			{ title: "One", startWord: words.indexOf("One") },
			{ title: "Two", startWord: words.indexOf("Two"), level: 1 },
			{
				title: "Three",
				startWord: wi.firstShownWord(
					byteLen("# One\n\nAlpha beta.\n\n# Two\n\nGamma delta epsilon.\n\n"),
				),
			},
		];

		const { bytes, chapterCount } = buildDeviceUpload({
			title: "Book",
			body: content,
			chaptersJson: JSON.stringify(stored),
			wordIndex: wi,
		});
		const parsed = parseRsvpV2(bytes);

		expect(chapterCount).toBe(3);
		expect(parsed.chapters).toEqual([
			{ title: "One", wordIndex: words.indexOf("One") },
			{ title: "Two", wordIndex: words.indexOf("Two") },
			{ title: "Three", wordIndex: words.indexOf("Three") },
		]);
		for (const c of parsed.chapters) expect(parsed.words[c.wordIndex]).toBe(c.title);
	});

	it("drops chapters outside the word list instead of pointing the device past the end", () => {
		const content = "alpha beta gamma";
		const wi = WordIndex.build(content);
		const { bytes } = buildDeviceUpload({
			title: "Book",
			body: content,
			chaptersJson: JSON.stringify([
				{ title: "Start", startWord: 0 },
				{ title: "Past end", startWord: wi.wordCount },
				{ title: "Negative", startWord: -1 },
			]),
			wordIndex: wi,
		});
		expect(parseRsvpV2(bytes).chapters).toEqual([{ title: "Start", wordIndex: 0 }]);
	});
	it("sorts chapters by word and drops fractional indices", () => {
		const content = "alpha beta gamma delta";
		const wi = WordIndex.build(content);
		const { bytes } = buildDeviceUpload({
			title: "Book",
			body: content,
			chaptersJson: JSON.stringify([
				{ title: "Late", startWord: 3 },
				{ title: "Half", startWord: 1.5 },
				{ title: "Early", startWord: 1 },
			]),
			wordIndex: wi,
		});
		expect(parseRsvpV2(bytes).chapters).toEqual([
			{ title: "Early", wordIndex: 1 },
			{ title: "Late", wordIndex: 3 },
		]);
	});
});

describe("parseStoredChapters", () => {
	it("reads startWord entries and ignores legacy or malformed ones", () => {
		expect(
			parseStoredChapters(
				JSON.stringify([
					{ title: "A", startWord: 4 },
					{ title: "B", startByte: 10 },
					{ startWord: 2 },
					null,
				]),
			),
		).toEqual([{ title: "A", startWord: 4 }]);
	});

	it("returns no chapters for empty, null or broken JSON", () => {
		expect(parseStoredChapters(null)).toEqual([]);
		expect(parseStoredChapters("")).toEqual([]);
		expect(parseStoredChapters("{not json")).toEqual([]);
		expect(parseStoredChapters('{"title":"x"}')).toEqual([]);
	});
});
