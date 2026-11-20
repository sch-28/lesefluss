// @vitest-environment node
import type { SyncResponse, SyncResponseBook } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { holdBookText } from "../../book-text-holds";
import { bookKeys } from "../../db/hooks/query-keys";
import type { Book } from "../../db/schema";
import { queryClient } from "../../query-client";

const takeInBookRevision = vi.fn(async (args: { claim?: () => boolean }) => args.claim?.() ?? true);
vi.mock("../../db/queries", () => ({
	queries: {
		takeInBookRevision: (args: { claim?: () => boolean }) => takeInBookRevision(args),
		getBook: async (id: string) => makeBook({ id, contentRev: 2 }),
	},
}));

const { takeInRevisions, withoutBooks } = await import("../revision-intake");

const MAP = { fromRev: 1, runs: [{ from: 0, to: 0, length: 3 }] };

function serverBook(overrides: Partial<SyncResponseBook> = {}): SyncResponseBook {
	return {
		bookId: "b1",
		title: "T",
		author: null,
		fileSize: 1,
		wordCount: 3,
		wordPosition: 0,
		content: "one two three",
		contentRev: 2,
		revisionMaps: [MAP],
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1,
		...overrides,
	};
}

const local = (overrides: Partial<Book> = {}) =>
	new Map([["b1", makeBook({ id: "b1", contentRev: 1, ...overrides })]]);

beforeEach(() => {
	takeInBookRevision.mockReset();
	takeInBookRevision.mockImplementation(async (args) => args.claim?.() ?? true);
});

describe("taking in revisions from a pull", () => {
	it("takes in a later revision that comes with its text and maps", async () => {
		queryClient.setQueryData(bookKeys.content("b1"), { content: "old text" });
		const r = await takeInRevisions({ books: [serverBook()] }, local(), true);
		expect(r.takenIn.map((b) => b.contentRev)).toEqual([2]);
		expect(r.heldBack.size).toBe(0);
		expect(takeInBookRevision).toHaveBeenCalledWith(
			expect.objectContaining({ bookId: "b1", fromRev: 1, toRev: 2 }),
		);
		// A reader opening now must not start on the old text its route prefetched.
		expect(queryClient.getQueryData(bookKeys.content("b1"))).toBeUndefined();
	});

	it("holds back a book it cannot take in", async () => {
		const cases: [SyncResponseBook, Map<string, Book>, boolean][] = [
			[serverBook({ content: undefined }), local(), true],
			[serverBook({ revisionMaps: undefined }), local(), true],
			[serverBook({ contentRev: 3 }), local(), true],
			[serverBook({ revisionMaps: [{ ...MAP, fromRev: 2 }] }), local(), true],
			[serverBook({ contentRev: 1 }), local({ contentRev: 2 }), true],
			[serverBook(), local(), false],
		];
		for (const [book, books, canTakeIn] of cases) {
			const r = await takeInRevisions({ books: [book] }, books, canTakeIn);
			expect(r.heldBack).toEqual(new Set(["b1"]));
		}
		expect(takeInBookRevision).not.toHaveBeenCalled();
	});

	it("waits while a reader holds the text", async () => {
		const release = holdBookText("b1");
		const r = await takeInRevisions({ books: [serverBook()] }, local(), true);
		release();
		expect(r.heldBack).toEqual(new Set(["b1"]));
	});

	it("holds back a book a reader opened while the intake ran", async () => {
		let release = () => {};
		takeInBookRevision.mockImplementation(async (args) => {
			release = holdBookText("b1");
			return args.claim?.() ?? true;
		});
		const r = await takeInRevisions({ books: [serverBook()] }, local(), true);
		release();
		expect(r.heldBack).toEqual(new Set(["b1"]));
	});

	it("holds back a book whose intake was refused or failed", async () => {
		takeInBookRevision.mockResolvedValueOnce(false);
		const refused = await takeInRevisions({ books: [serverBook()] }, local(), true);
		takeInBookRevision.mockRejectedValueOnce(new Error("disk"));
		const failed = await takeInRevisions({ books: [serverBook()] }, local(), true);
		expect([refused.heldBack, failed.heldBack]).toEqual([new Set(["b1"]), new Set(["b1"])]);
	});

	it("lets a tombstone through and passes over a book deleted here", async () => {
		const tombstone = await takeInRevisions(
			{ books: [serverBook({ deleted: true, contentRev: 3 })] },
			local(),
			true,
		);
		const gone = await takeInRevisions({ books: [serverBook()] }, local({ deleted: true }), true);
		expect([tombstone.heldBack.size, gone.heldBack.size]).toEqual([0, 0]);
	});

	it("keeps a book whose later revisions kept the text it holds, with its anchors", async () => {
		const identity = serverBook({
			contentRev: 3,
			textRev: 2,
			content: undefined,
			revisionMaps: undefined,
		});
		const atTextRev = await takeInRevisions({ books: [identity] }, local({ contentRev: 2 }), true);
		const beforeIt = await takeInRevisions({ books: [identity] }, local({ contentRev: 1 }), true);
		expect(atTextRev).toEqual({ takenIn: [], heldBack: new Set() });
		expect(beforeIt.heldBack).toEqual(new Set(["b1"]));
		expect(takeInBookRevision).not.toHaveBeenCalled();
	});

	it("passes over a book at the same revision or one this device does not hold", async () => {
		const same = await takeInRevisions({ books: [serverBook({ contentRev: 1 })] }, local(), true);
		const unknown = await takeInRevisions({ books: [serverBook()] }, new Map(), true);
		expect([same.heldBack.size, unknown.heldBack.size]).toEqual([0, 0]);
	});

	it("leaves out a held-back book's entry and every anchor of it", () => {
		const row = (bookId: string) => ({ bookId }) as never;
		const data = {
			books: [row("b1"), row("b2")],
			highlights: [row("b1"), row("b2")],
			readingSessions: [row("b1")],
			readingGoals: [row("b1")],
			bookmarks: [row("b2")],
		} as unknown as SyncResponse;
		const kept = withoutBooks(data, new Set(["b1"]));
		expect(kept.books).toEqual([row("b2")]);
		expect(kept.highlights).toEqual([row("b2")]);
		expect(kept.readingSessions).toEqual([]);
		expect(kept.readingGoals).toEqual([]);
		expect(kept.bookmarks).toEqual([row("b2")]);
	});
});
