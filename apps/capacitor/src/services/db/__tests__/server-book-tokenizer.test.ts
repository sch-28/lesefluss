// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { addServerBookWithContent, loadBookWordIndex } = await import("../queries/books");

const TEXT = "Привет 日本";

function serverBook(id: string, tokenizerVersion: number | undefined, size = TEXT.length) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "txt",
		size,
		isActive: false,
		addedAt: 1,
		updatedAt: 1,
		metadataUpdatedAt: 1,
		tokenizerVersion,
	};
}

beforeEach(() => {
	raw.exec("DELETE FROM book_content; DELETE FROM books;");
});

describe("a book pulled from the server", () => {
	it("is indexed with the tokenizer version it arrived with", async () => {
		await addServerBookWithContent(serverBook("v2", 2), TEXT);
		await addServerBookWithContent(serverBook("v1", 1), TEXT);
		const words = async (id: string) =>
			(await loadBookWordIndex(id))?.listEntries().map((e) => e.word);
		expect(await words("v2")).toEqual(["Привет", "日", "本"]);
		expect(await words("v1")).not.toEqual(await words("v2"));
	});

	it("rebuilds an oversized book's index with its version too", async () => {
		await addServerBookWithContent(serverBook("big", 2, Number.MAX_SAFE_INTEGER), TEXT);
		const wi = await loadBookWordIndex("big");
		expect(wi?.wordCount).toBe(3);
	});
});
