// @vitest-environment node
import {
	alignTexts,
	revisionContentHash,
	type SyncResponse,
	type SyncResponseBook,
} from "@lesefluss/core";
import { QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { holdBookText } from "../../book-text-holds";
import { bookKeys } from "../../db/hooks/query-keys";
import type { Book } from "../../db/schema";
import { queryClient } from "../../query-client";

const takeInBookRevision = vi.fn(async (args: { claim?: () => boolean }) => args.claim?.() ?? true);
const takeInIdentityRevision = vi.fn(async (_args: unknown) => true);
let localText: string | null = "one two three";
vi.mock("@capacitor/preferences", () => ({
	Preferences: { get: async () => ({ value: null }), set: async () => {}, remove: async () => {} },
}));
vi.mock("../../db/queries", () => ({
	queries: {
		takeInBookRevision: (args: { claim?: () => boolean }) => takeInBookRevision(args),
		takeInIdentityRevision: (args: unknown) => takeInIdentityRevision(args),
		getBook: async (id: string) => makeBook({ id, contentRev: 2 }),
		getBookContent: async () => (localText === null ? undefined : { content: localText }),
	},
}));

const alignOffThread = vi.fn(alignTexts);
vi.mock("../align-off-thread", () => ({
	alignOffThread: (...args: Parameters<typeof alignTexts>) => alignOffThread(...args),
}));

const carryPendingPosition = vi.fn();
vi.mock("../../pending-position", () => ({
	carryPendingPosition: (...args: unknown[]) => carryPendingPosition(...args),
}));

const reportEvent = vi.fn();
vi.mock("../../telemetry", () => ({
	reportEvent: (...args: unknown[]) => reportEvent(...args),
}));

const { pullWhenHeldBookFreed, takeInRevisions, withoutBooks } = await import("../revision-intake");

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

const UNRELATED = "alpha beta gamma";

beforeEach(() => {
	localText = "one two three";
	alignOffThread.mockClear();
	reportEvent.mockReset();
	carryPendingPosition.mockReset();
	takeInBookRevision.mockReset();
	takeInBookRevision.mockImplementation(async (args) => args.claim?.() ?? true);
	takeInIdentityRevision.mockReset();
	takeInIdentityRevision.mockResolvedValue(true);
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
			[serverBook({ revisionMaps: undefined, content: UNRELATED }), local(), true],
			[serverBook({ contentRev: 3, content: UNRELATED }), local(), true],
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
		expect(r.heldReasons.get("b1")).toBe("reader-open");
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

	it("takes in a later revision that kept the text it holds with its markup, the anchors untouched", async () => {
		const identity = serverBook({
			contentRev: 3,
			textRev: 2,
			content: undefined,
			revisionMaps: undefined,
			markup: "{}",
		});
		// A reader open on the book counts the same words: it does not hold the markup back.
		const release = holdBookText("b1");
		try {
			const r = await takeInRevisions({ books: [identity] }, local({ contentRev: 2 }), true);
			expect(r.takenIn.map((b) => b.id)).toEqual(["b1"]);
			expect(r.heldBack).toEqual(new Set());
		} finally {
			release();
		}
		expect(takeInIdentityRevision).toHaveBeenCalledWith({
			bookId: "b1",
			fromRev: 2,
			toRev: 3,
			markup: "{}",
		});
		expect(takeInBookRevision).not.toHaveBeenCalled();
		// A position saved while the reader read revision 2 counts the same word in 3.
		expect(carryPendingPosition).toHaveBeenCalledWith("b1", 2, 3, expect.any(Function));
		const translate = carryPendingPosition.mock.calls[0]?.[3] as (word: number) => number;
		expect(translate(7)).toBe(7);
	});

	it("takes a kept text's rebuilt Contents in, and keeps its own when the server sends none", async () => {
		const chapters = JSON.stringify([{ title: "Two", startWord: 5 }]);
		const kept = { contentRev: 3, textRev: 2, content: undefined, revisionMaps: undefined };
		const rebuilt = serverBook({ ...kept, markup: "{}", chapters });
		await takeInRevisions({ books: [rebuilt] }, local({ contentRev: 2 }), true);
		expect(takeInIdentityRevision).toHaveBeenLastCalledWith(expect.objectContaining({ chapters }));

		const oversized = serverBook({ ...kept, markup: "{}", chapters: null });
		await takeInRevisions({ books: [oversized] }, local({ contentRev: 2 }), true);
		expect(takeInIdentityRevision.mock.lastCall?.[0]).not.toHaveProperty("chapters");
	});

	it("leaves a kept text as it is when it may not take revisions in, or the take-in fails", async () => {
		const identity = serverBook({
			contentRev: 3,
			textRev: 2,
			content: undefined,
			revisionMaps: undefined,
		});
		const notNow = await takeInRevisions({ books: [identity] }, local({ contentRev: 2 }), false);
		takeInIdentityRevision.mockRejectedValueOnce(new Error("disk"));
		const failed = await takeInRevisions({ books: [identity] }, local({ contentRev: 2 }), true);
		for (const r of [notNow, failed]) {
			expect(r).toEqual({
				takenIn: [],
				heldBack: new Set(),
				heldViews: new Map(),
				heldReasons: new Map(),
			});
		}
		expect(takeInIdentityRevision).toHaveBeenCalledTimes(1);
	});

	it("holds back a book whose kept text is newer than the one it holds", async () => {
		const identity = serverBook({
			contentRev: 3,
			textRev: 2,
			content: undefined,
			revisionMaps: undefined,
		});
		const beforeIt = await takeInRevisions({ books: [identity] }, local({ contentRev: 1 }), true);
		expect(beforeIt.heldBack).toEqual(new Set(["b1"]));
		expect(takeInIdentityRevision).not.toHaveBeenCalled();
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

	it("replaces a held-back entry by its view and still leaves out its anchors", () => {
		const row = (bookId: string) => ({ bookId }) as never;
		const view = { bookId: "b1", wordPosition: 4 } as SyncResponseBook;
		const data = {
			books: [row("b1"), row("b2")],
			highlights: [row("b1")],
			readingSessions: [],
		} as unknown as SyncResponse;
		const kept = withoutBooks(data, new Set(["b1"]), new Map([["b1", view]]));
		expect(kept.books).toEqual([view, row("b2")]);
		expect(kept.highlights).toEqual([]);
	});

	it("keeps a screen that shows the book on the cache the intake refreshes", async () => {
		queryClient.setQueryData(bookKeys.detail("b1"), { title: "before" });
		const observer = new QueryObserver(queryClient, {
			queryKey: bookKeys.detail("b1"),
			queryFn: async () => ({ title: "after" }),
			staleTime: Number.POSITIVE_INFINITY,
		});
		const unsubscribe = observer.subscribe(() => {});
		await takeInRevisions({ books: [serverBook()] }, local(), true);
		await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual({ title: "after" }));
		unsubscribe();
		queryClient.clear();
	});
});

describe("a server text without maps that lead to it", () => {
	const ownText = (overrides: Partial<Book> = {}) =>
		local({ contentRev: 2, contentHash: revisionContentHash("one two three", 1), ...overrides });
	const otherText = (overrides: Partial<SyncResponseBook> = {}) =>
		serverBook({ content: "zero one two three", revisionMaps: undefined, ...overrides });

	it("aligns the device's own text to it and takes it in", async () => {
		const r = await takeInRevisions({ books: [otherText({ contentRev: 4 })] }, local(), true);
		expect(r.heldBack.size).toBe(0);
		expect(takeInBookRevision).toHaveBeenCalledWith(
			expect.objectContaining({
				fromRev: 1,
				toRev: 4,
				aligned: true,
				maps: [[{ from: 0, to: 1, length: 3 }]],
			}),
		);
	});

	it("takes in another text of the same revision the same way", async () => {
		const r = await takeInRevisions({ books: [otherText()] }, ownText(), true);
		expect(r.heldBack.size).toBe(0);
		expect(takeInBookRevision).toHaveBeenCalledWith(
			expect.objectContaining({ fromRev: 2, toRev: 2, aligned: true }),
		);
	});

	it("passes over the same text at the same revision without aligning", async () => {
		const same = otherText({ content: "one two three" });
		const r = await takeInRevisions({ books: [same] }, ownText(), true);
		const hashless = await takeInRevisions({ books: [same] }, ownText({ contentHash: null }), true);
		expect([r.heldBack.size, hashless.heldBack.size]).toEqual([0, 0]);
		expect(alignOffThread).not.toHaveBeenCalled();
		expect(takeInBookRevision).not.toHaveBeenCalled();
	});

	it("keeps its own text when the texts do not align, merging none of the server's anchors", async () => {
		const unrelated = otherText({ content: UNRELATED });
		const r = await takeInRevisions({ books: [unrelated] }, ownText(), true);
		expect(r.heldBack).toEqual(new Set(["b1"]));
		expect(r.heldReasons.get("b1")).toBe("texts-differ");
		expect(r.heldViews.size).toBe(0);
		expect(takeInBookRevision).not.toHaveBeenCalled();
		await takeInRevisions({ books: [unrelated] }, ownText(), true);
		expect(alignOffThread).toHaveBeenCalledTimes(1);
	});

	it("holds another text of the same revision back while a reader has the book open", async () => {
		const release = holdBookText("b1");
		const r = await takeInRevisions({ books: [otherText()] }, ownText(), true);
		release();
		expect(r.heldReasons.get("b1")).toBe("reader-open");
		expect(r.heldViews.size).toBe(0);
		expect(alignOffThread).not.toHaveBeenCalled();
	});

	it("leaves a backup's text at the same revision alone", async () => {
		const r = await takeInRevisions({ books: [otherText()] }, ownText(), false);
		expect(r.heldBack.size).toBe(0);
	});

	it("holds back a book whose alignment failed", async () => {
		alignOffThread.mockImplementationOnce(() => {
			throw new Error("worker died");
		});
		const r = await takeInRevisions({ books: [otherText()] }, ownText(), true);
		expect(r.heldReasons.get("b1")).toBe("intake-failed");
	});
});

// Rev 2 dropped "four" (rev 1 word 3) and put two words before "eight".
const BACK_MAP = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 3 },
		{ from: 4, to: 3, length: 3 },
		{ from: 7, to: 8, length: 3 },
	],
};

describe("a book held back while a reader has it open", () => {
	const held = (overrides: Partial<SyncResponseBook>) =>
		serverBook({ revisionMaps: [BACK_MAP], updatedAt: 500, ...overrides });
	// Earlier tests leave books awaiting a release no listener heard.
	beforeEach(() => {
		const stop = pullWhenHeldBookFreed(() => {});
		holdBookText("b1")();
		stop();
	});

	it("still merges the server's position, counted in the text the reader holds", async () => {
		const release = holdBookText("b1");
		const r = await takeInRevisions(
			{ books: [held({ wordPosition: 8 })] },
			local({ wordCount: 10 }),
			true,
		);
		release();
		expect(r.heldBack).toEqual(new Set(["b1"]));
		expect(r.heldViews.get("b1")).toMatchObject({
			wordPosition: 7,
			updatedAt: 500,
			contentRev: 1,
			wordCount: 10,
			content: undefined,
		});
	});

	it("ranks a position on a word the held text lacks below the server's", async () => {
		const release = holdBookText("b1");
		const r = await takeInRevisions({ books: [held({ wordPosition: 6 })] }, local(), true);
		release();
		expect(r.heldViews.get("b1")).toMatchObject({ updatedAt: 499, contentRev: 1 });
	});

	it("merges nothing without the maps back, or from a backup", async () => {
		const release = holdBookText("b1");
		const noMaps = await takeInRevisions(
			{ books: [held({ revisionMaps: undefined })] },
			local(),
			true,
		);
		const backup = await takeInRevisions({ books: [held({})] }, local(), false);
		release();
		expect([noMaps.heldViews.size, backup.heldViews.size]).toEqual([0, 0]);
	});

	it("pulls again once the reader lets the text go, and only for a book it held back", async () => {
		const pull = vi.fn();
		const stop = pullWhenHeldBookFreed(pull);
		const other = holdBookText("b2");
		other();
		expect(pull).not.toHaveBeenCalled();
		const release = holdBookText("b1");
		const again = holdBookText("b1");
		await takeInRevisions({ books: [held({})] }, local(), true);
		release();
		expect(pull).not.toHaveBeenCalled();
		again();
		again();
		holdBookText("b1")();
		stop();
		expect(pull).toHaveBeenCalledTimes(1);
	});

	it("pulls again when a reader that refused the intake lets the text go during its rollback", async () => {
		const pull = vi.fn();
		const stop = pullWhenHeldBookFreed(pull);
		takeInBookRevision.mockImplementation(async (args) => {
			const release = holdBookText("b1");
			const claimed = args.claim?.() ?? true;
			release();
			return claimed;
		});
		const r = await takeInRevisions({ books: [held({})] }, local(), true);
		stop();
		expect(r.heldReasons.get("b1")).toBe("reader-open");
		expect(pull).toHaveBeenCalledTimes(1);
	});
});

describe("reporting books held back", () => {
	// A pull where no book stays held back ends every reader-hold count.
	beforeEach(() => takeInRevisions({ books: [] }, local(), true));

	const reasonOf = async (book: SyncResponseBook, books = local()) =>
		(await takeInRevisions({ books: [book] }, books, true)).heldReasons.get("b1");

	it("names why each book stayed at its revision", async () => {
		expect(await reasonOf(serverBook({ content: undefined }))).toBe("no-content");
		expect(await reasonOf(serverBook({ revisionMaps: undefined, content: UNRELATED }))).toBe(
			"texts-differ",
		);
		expect(await reasonOf(serverBook({ contentRev: 1 }), local({ contentRev: 2 }))).toBe(
			"server-older",
		);
		takeInBookRevision.mockResolvedValueOnce(false);
		expect(await reasonOf(serverBook())).toBe("intake-refused");
		takeInBookRevision.mockRejectedValueOnce(new Error("disk"));
		expect(await reasonOf(serverBook())).toBe("intake-failed");
		const release = holdBookText("b1");
		expect(await reasonOf(serverBook())).toBe("reader-open");
		release();
	});

	it("reports a book held back by a failure, naming the reason, once per launch", async () => {
		const stuck = serverBook({ bookId: "b2", revisionMaps: undefined, content: UNRELATED });
		const books = new Map([["b2", makeBook({ id: "b2", contentRev: 1 })]]);
		await takeInRevisions({ books: [stuck] }, books, true);
		await takeInRevisions({ books: [stuck] }, books, true);
		expect(reportEvent.mock.calls).toEqual([
			["revision_held_back", { message: "texts-differ", extra: { "texts-differ": 1 } }],
		]);
	});

	it("reports a reader hold only once it lasted several pulls", async () => {
		const open = serverBook({ bookId: "b3" });
		const books = new Map([["b3", makeBook({ id: "b3", contentRev: 1 })]]);
		const release = holdBookText("b3");
		for (let i = 0; i < 2; i++) await takeInRevisions({ books: [open] }, books, true);
		expect(reportEvent).not.toHaveBeenCalled();
		await takeInRevisions({ books: [open] }, books, true);
		release();
		expect(reportEvent).toHaveBeenCalledWith("revision_held_back", {
			message: "reader-open-long",
			extra: { "reader-open-long": 1 },
		});
	});

	it("starts the count again once the reader let the book go", async () => {
		const first = holdBookText("b1");
		for (let i = 0; i < 2; i++) await takeInRevisions({ books: [serverBook()] }, local(), true);
		first();
		await takeInRevisions({ books: [serverBook()] }, local(), true);
		const second = holdBookText("b1");
		for (let i = 0; i < 2; i++) await takeInRevisions({ books: [serverBook()] }, local(), true);
		second();
		expect(reportEvent).not.toHaveBeenCalled();
	});

	it("reports nothing for a backup, which is no source of revisions", async () => {
		await takeInRevisions({ books: [serverBook({ content: undefined })] }, local(), false);
		expect(reportEvent).not.toHaveBeenCalled();
	});
});
