import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import {
	goldenCorpus,
	LONE_SURROGATE_PIECES,
	V2_SYMBOL_PIECES,
} from "../../../../../../packages/core/src/__tests__/tokenizer-corpus";
import { MAX_DEVICE_WORD_BYTES } from "../builder";
import { buildDeviceUpload, rsvpStreamVersionFor } from "../device-upload";
import { parseRsvpV2 } from "../parser";

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

function upload(
	content: string,
	tokenizer: 1 | 2,
	chapters: { title: string; startWord: number }[] = [],
) {
	const wordIndex = WordIndex.build(content, tokenizer);
	const { bytes } = buildDeviceUpload({
		title: "Golden",
		author: "Author",
		body: content,
		chaptersJson: JSON.stringify(chapters),
		wordIndex,
		stream: rsvpStreamVersionFor(tokenizer),
	});
	return { wordIndex, bytes, words: wordIndex.listEntries().map((e) => e.word) };
}

describe("stream 1, the upload of a tokenizer-v1 book", () => {
	// Captured from the builder before stream versions existed: a device that
	// holds a v1 book keeps counting the same words, so it is never sent again.
	it("is byte for byte the upload it always was", () => {
		const frankenstein = readFileSync(join(FIXTURE_DIR, "frankenstein.txt"), "utf-8");
		const chapters = [
			{ title: "Letter 1", startWord: 0 },
			{ title: "Chapter 1", startWord: 9000 },
		];
		expect(sha(upload(frankenstein, 1, chapters).bytes)).toBe("bda930b94bf8cb10");
		expect(sha(upload(goldenCorpus(), 1).bytes)).toBe("3b4c776d1ed6632d");
	});

	it("is what an upload without a stream sends", () => {
		const content = goldenCorpus(5000);
		const wordIndex = WordIndex.build(content, 1);
		const unversioned = buildDeviceUpload({
			title: "T",
			body: content,
			chaptersJson: null,
			wordIndex,
		});
		const stream1 = buildDeviceUpload({
			title: "T",
			body: content,
			chaptersJson: null,
			wordIndex,
			stream: 1,
		});
		expect(stream1.bytes).toEqual(unversioned.bytes);
	});
});

describe("stream 2, the upload of a tokenizer-v2 book", () => {
	it.each([
		["the mixed-script corpus", goldenCorpus()],
		["the symbol corpus", goldenCorpus(60000, V2_SYMBOL_PIECES)],
		["lone surrogates", goldenCorpus(20000, [...V2_SYMBOL_PIECES, ...LONE_SURROGATE_PIECES])],
		["Cyrillic", "Привет, мир! Съешь же ещё этих мягких французских булок."],
		["Greek", "Ελλάδα, γεια σου κόσμε. Ξεσκεπάζω την ψυχοφθόρα βδελυγμία."],
		["CJK", "日本語の文章。「東京」へ行きます。漢字、かな、カナ。中文句子，标点符号！"],
	])("reaches the device as the app's own words: %s", (_name, content) => {
		const { bytes, words } = upload(content, 2);
		const parsed = parseRsvpV2(bytes);
		expect(parsed.words).toEqual(words);
		expect(parsed.stats.strayLines).toBe(0);
		expect(parsed.stats.v2Remaining).toBe(0);
		expect(parsed.stats.finalState).toBe("DONE");
	});

	// A device copy in stream 2 is never sent again, so a change here needs a stream 3.
	it("is the same bytes every time", () => {
		const content = goldenCorpus(60000, V2_SYMBOL_PIECES);
		expect(upload(content, 2).bytes).toEqual(upload(content, 2).bytes);
		expect(sha(upload(content, 2).bytes)).toBe("2bc029f668c980a9");
	});

	it("cuts a word past the device's line limit so every later word keeps its number", () => {
		// Thai is written without spaces, so a long run is one word.
		const run = "กขคงจฉชซ".repeat(200);
		const content = `before ${run} after ${"日".repeat(3)}`;
		const { bytes, words } = upload(content, 2);
		const parsed = parseRsvpV2(bytes);

		expect(parsed.words.length).toBe(words.length);
		const long = words.indexOf(run);
		expect(new TextEncoder().encode(parsed.words[long]).length).toBeLessThanOrEqual(
			MAX_DEVICE_WORD_BYTES,
		);
		expect(run.startsWith(parsed.words[long])).toBe(true);
		expect(parsed.words.slice(long + 1)).toEqual(words.slice(long + 1));
	});

	it("keeps stream 1 as it was, so its over-long word still shifts the device's words", () => {
		const run = "a".repeat(MAX_DEVICE_WORD_BYTES + 10);
		const content = `before ${run} after`;
		const wordIndex = WordIndex.build(content, 1);
		const { bytes } = buildDeviceUpload({
			title: "T",
			body: content,
			chaptersJson: null,
			wordIndex,
			stream: 1,
		});
		expect(parseRsvpV2(bytes).words).not.toEqual(wordIndex.listEntries().map((e) => e.word));
	});
});
