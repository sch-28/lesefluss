// @vitest-environment node
import type { SyncBook } from "@lesefluss/core";
import { expect, test } from "vitest";
import { withoutContent } from "./book-revisions";

test("an entry whose text is not taken loses the link ranges that count its words", () => {
	const book: SyncBook = {
		bookId: "b",
		title: "T",
		author: null,
		fileSize: 9,
		wordCount: 2,
		wordPosition: 0,
		content: "refused text",
		chapters: '[{"title":"One","startWord":0}]',
		linkRanges: JSON.stringify([{ href: "https://a.test", startWord: 1, endWord: 1 }]),
		tokenizerVersion: 1,
		contentRev: 2,
		revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] },
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1_000,
	};
	expect(withoutContent(book)).toMatchObject({
		content: undefined,
		chapters: undefined,
		linkRanges: undefined,
		tokenizerVersion: undefined,
		contentRev: undefined,
		revisionMap: undefined,
		fileSize: null,
		wordCount: null,
	});
});
