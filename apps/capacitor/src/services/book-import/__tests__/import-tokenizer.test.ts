// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { runImportPipeline } from "@lesefluss/book-import";
import { SYNTHETIC_FIXTURES } from "@lesefluss/book-import/fidelity/fixtures";
import { buildEpub } from "@lesefluss/book-import/test-fixtures/build-epub";
import { WordIndex, wordPos } from "@lesefluss/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { buildImportedBookRow } = await import("../commit");
const { addBookWithContent, getBook } = await import("../../db/queries/books");

const found = SYNTHETIC_FIXTURES.find((f) => f.name === "scripts-and-symbols");
if (!found) throw new Error("scripts-and-symbols fixture missing");
const SCRIPTS = found;

const SAMPLES = [
	"Война",
	"мир.",
	"Ἐν",
	"λόγος.",
	"吾",
	"輩",
	"한국어",
	"∑∫√∞",
	"≠",
	"½",
	"€",
	"😀",
];

async function importScripts(bookFormat: boolean) {
	const bytes = await buildEpub(SCRIPTS.epub);
	return runImportPipeline(
		{ kind: "bytes", bytes, fileName: "scripts.epub" },
		bookFormat ? { bookFormat: {} } : {},
	);
}

async function commit(id: string, bookFormat: boolean) {
	const payload = await importScripts(bookFormat);
	const row = buildImportedBookRow(payload, {}, undefined, { id, addedAt: 1, size: 1 });
	await addBookWithContent(row, payload.content);
	return payload;
}

describe("the tokenizer of a new import", () => {
	it("is v2 for the book-format importer and keeps every symbol, Cyrillic, Greek and CJK word", async () => {
		const payload = await commit("bf000001", true);
		const book = await getBook("bf000001");
		expect(book?.tokenizerVersion).toBe(2);

		const words = WordIndex.build(payload.content, 2);
		expect(book?.wordCount).toBe(words.wordCount);
		const tokens = Array.from({ length: words.wordCount }, (_, i) => words.wordAt(wordPos(i)).word);
		for (const sample of SAMPLES) expect(tokens).toContain(sample);
		expect(words.wordCount).toBeGreaterThan(WordIndex.build(payload.content, 1).wordCount);
	});

	it("stays v1 for the legacy importer, with the word count v1 always gave it", async () => {
		const payload = await commit("ae000001", false);
		const book = await getBook("ae000001");
		expect(book?.tokenizerVersion).toBe(1);
		expect(book?.wordCount).toBe(WordIndex.build(payload.content, 1).wordCount);
	});
});
