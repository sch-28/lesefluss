import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, BookPageMap } from "../../db/schema";
import { buildPageMap, wordsOf } from "../build";

let book: Partial<Book> | undefined;
let content: string | undefined;
let rows = new Map<string, BookPageMap>();
const getBook = vi.fn(async () => book as Book | undefined);
const getBookContent = vi.fn(async () => (content === undefined ? undefined : { content }));
let duringBuild: () => void = () => {};

vi.mock("../../db/queries", () => ({ queries: { getBook, getBookContent } }));
vi.mock("../../db/queries/page-maps", () => ({
	getPageMapRow: async (id: string) => rows.get(id) ?? null,
	putPageMapRow: vi.fn(async (row: BookPageMap) => void rows.set(row.bookId, row)),
}));
vi.mock("../off-thread", () => ({
	buildPageMapOffThread: async (request: { content: string; leads: string[] }) => {
		duringBuild();
		return buildPageMap(wordsOf(request.content, 2), request.leads, 2);
	},
}));

const { buildPageMapFor, currentPageMap } = await import("..");

const PAGES = ["First page words are here.", "Second page has more words.", "Third and last."];

beforeEach(() => {
	book = {
		id: "b1",
		deleted: false,
		originalSha256: "abc",
		contentRev: 3,
		tokenizerVersion: 2,
		wordCount: 13,
	} as Partial<Book>;
	content = PAGES.join("\n\n");
	rows = new Map();
	duringBuild = () => {};
	getBook.mockClear();
	getBookContent.mockClear();
});

describe("a book's page map", () => {
	it("C8: is stored under the book's file, text revision and tokenizer, and read back while they hold", async () => {
		const map = await buildPageMapFor("b1", PAGES);
		expect(map?.starts).toEqual([0, 5, 10]);
		expect(rows.get("b1")).toMatchObject({
			sourceSha256: "abc",
			contentRev: 3,
			tokenizerVersion: 2,
		});
		expect(await currentPageMap(book as Book)).toEqual(map);
	});

	it("keeps its key when the file's fingerprint is filled in later", async () => {
		const sha = "a".repeat(64);
		book = { ...book, originalSha256: null, filePath: `originals/${sha}.pdf` };
		await buildPageMapFor("b1", PAGES);
		expect(await currentPageMap({ ...book, originalSha256: sha } as Book)).not.toBeNull();
	});

	it("is not used when the stored map does not hold for the book", async () => {
		await buildPageMapFor("b1", PAGES);
		const row = rows.get("b1") as BookPageMap;
		rows.set("b1", { ...row, starts: "[0, 10, 5]" });
		expect(await currentPageMap(book as Book)).toBeNull();
		rows.set("b1", { ...row, starts: "not json" });
		expect(await currentPageMap(book as Book)).toBeNull();
		rows.set("b1", row);
		expect(await currentPageMap({ ...book, wordCount: 8 } as Book)).toBeNull();
	});

	it("C8b: is stale once a sync revision, a new tokenizer or another file changes the book", async () => {
		await buildPageMapFor("b1", PAGES);
		const stale = [
			{ contentRev: 4 },
			{ tokenizerVersion: 1 },
			{ originalSha256: "def" },
			{ originalSha256: null },
		];
		for (const change of stale) {
			expect(
				await currentPageMap({ ...(book as Book), ...change }),
				JSON.stringify(change),
			).toBeNull();
		}
	});

	it("C8b: is rebuilt from the new text after a sync revision and stored under the new revision", async () => {
		await buildPageMapFor("b1", PAGES);
		const revised = ["A new opening page.", ...PAGES.slice(1)];
		book = { ...book, contentRev: 4 };
		content = revised.join("\n\n");
		const map = await buildPageMapFor("b1", revised);
		expect(map?.starts).toEqual([0, 4, 9]);
		expect(rows.get("b1")?.contentRev).toBe(4);
		expect(await currentPageMap(book as Book)).toEqual(map);
	});

	it("is not stored when the text changes while it is being built", async () => {
		duringBuild = () => {
			book = { ...book, contentRev: 4 };
		};
		expect(await buildPageMapFor("b1", PAGES)).toBeNull();
		expect(rows.size).toBe(0);
	});

	it("is not built for a deleted book or one without text", async () => {
		book = { ...book, deleted: true };
		expect(await buildPageMapFor("b1", PAGES)).toBeNull();
		book = { ...book, deleted: false };
		content = undefined;
		expect(await buildPageMapFor("b1", PAGES)).toBeNull();
		expect(rows.size).toBe(0);
	});

	it("builds once for two callers at the same time", async () => {
		const [a, b] = await Promise.all([buildPageMapFor("b1", PAGES), buildPageMapFor("b1", PAGES)]);
		expect(a).toBe(b);
		expect(getBookContent).toHaveBeenCalledTimes(1);
	});
});
