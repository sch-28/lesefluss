import {
	CONTENT_QUOTA_EXCEEDED,
	type ContentQuotaExceeded,
	type SyncPayload,
	type SyncPushStamps,
} from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/preferences", () => {
	const store = new Map<string, string>();
	return {
		Preferences: {
			get: vi.fn(async ({ key }: { key: string }) => ({ value: store.get(key) ?? null })),
			set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
				store.set(key, value);
			}),
			remove: vi.fn(async ({ key }: { key: string }) => {
				store.delete(key);
			}),
		},
	};
});

vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));

vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => true),
	hasCompletedPull: () => true,
	hasAdoptedServerSettings: vi.fn(async () => true),
}));

const { B, book, serverIds } = vi.hoisted(() => ({
	B: "000000b1",
	book: {
		id: "000000b1",
		title: "Book",
		author: null,
		fileFormat: "epub",
		size: 30,
		wordCount: 6,
		wordPosition: 4,
		chapterStatus: "fetched",
		deleted: false,
		tokenizerVersion: 1,
		contentRev: 3,
		contentHash: "old",
		updatedAt: 1_000,
		metadataUpdatedAt: 1_000,
	},
	serverIds: { current: new Set<string>(["000000b1"]) },
}));

vi.mock("../server-content-cache", async (importOriginal) => ({
	...(await importOriginal<typeof import("../server-content-cache")>()),
	getServerContentIds: vi.fn(async () => serverIds.current),
}));

vi.mock("../../db/queries", () => ({
	queries: {
		getBooksForSync: vi.fn(async () => [book]),
		getBookContent: vi.fn(async () => undefined),
		getSettings: vi.fn(async () => ({
			readerFontSize: 16,
			syncHighlights: true,
			syncGlossary: true,
			syncStats: true,
			updatedAt: 1_000,
		})),
		getAllHighlights: vi.fn(async () => [
			{
				id: "h1",
				bookId: "000000b1",
				startWord: 3,
				startCharInWord: 0,
				endWord: 5,
				endCharInWord: 1,
				color: "yellow",
				note: null,
				text: null,
				createdAt: 1,
				updatedAt: 1,
			},
		]),
		getAllEntries: vi.fn(async () => []),
		getSeriesForSync: vi.fn(async () => []),
		getAllGoalsForSync: vi.fn(async () => [
			{
				id: "g1",
				bookId: "000000b1",
				mode: "pace",
				status: "active",
				startedAt: 1,
				startWord: 1,
				planStartDate: "2026-01-01",
				planStartWord: 3,
				targetDate: "2026-02-01",
				dailyPercent: 1,
				dailyMinutes: null,
				carriedDaysMet: 0,
				completedAt: null,
				reminderTime: null,
				deleted: false,
				createdAt: 1,
				updatedAt: 1,
			},
		]),
		getAllCollectionsForSync: vi.fn(async () => []),
		getAllCollectionBooksForSync: vi.fn(async () => []),
		getAllCollectionEntriesForSync: vi.fn(async () => []),
		getAllConnectorsForSync: vi.fn(async () => []),
		getAllCustomThemesForSync: vi.fn(async () => []),
		getAllSavedMixesForSync: vi.fn(async () => []),
		getAllSmartShelvesForSync: vi.fn(async () => []),
		getAllBookmarksForSync: vi.fn(async () => [
			{
				id: "m1",
				bookId: "000000b1",
				word: 5,
				label: null,
				deleted: false,
				createdAt: 1,
				updatedAt: 1,
			},
		]),
		getAllWishlistForSync: vi.fn(async () => []),
		getReadingSessionsSince: vi.fn(async () => [
			{
				id: "s1",
				bookId: "000000b1",
				mode: "scroll",
				startedAt: 1,
				endedAt: 2,
				durationMs: 1,
				wordsRead: 3,
				startWord: 1,
				endWord: 4,
				furthestWord: 4,
				wpmAvg: null,
				fontSize: null,
				segmentWpm: null,
				updatedAt: 1,
			},
		]),
		getSpeedTests: vi.fn(async () => []),
		adoptBookStamps: vi.fn(async () => {}),
		adoptSettingsStamp: vi.fn(async () => {}),
	},
}));

vi.mock("../../telemetry", () => ({ reportEvent: vi.fn() }));

vi.mock("../revise", async (importOriginal) => ({
	...(await importOriginal<typeof import("../revise")>()),
	takeInRevision: vi.fn(async () => true),
}));

const { answer, pushed } = vi.hoisted(() => ({
	answer: {
		current: (): Promise<Response> => Promise.resolve(new Response(null, { status: 204 })),
	},
	pushed: [] as unknown[],
}));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (_path: string, options?: { body?: string }) => {
		if (options?.body) pushed.push(JSON.parse(options.body));
		return answer.current();
	}),
}));

import { AuthedFetchError } from "../../authed-fetch";
import { pushRevision } from "../index";
import { setMergedLists } from "../merged-lists";
import { type BookRevise, takeInRevision } from "../revise";
import { recordServerTime } from "../server-clock";

recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

/** "zero" is new before word 2: every word from 2 on moves up by one. */
const REVISE: BookRevise = {
	bookId: B,
	fromRev: 3,
	content: "one two zero three four five six",
	markup: null,
	chapters: null,
	linkRanges: null,
	tokenizerVersion: 1,
	wordCount: 7,
	size: 33,
	contentHash: "new",
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 4 },
	],
	keepsText: false,
	importerVersion: 2,
};

const stamped = (stamps: Partial<SyncPushStamps>) => () =>
	Promise.resolve(
		new Response(JSON.stringify({ books: [], settingsUpdatedAt: null, ...stamps }), {
			status: 200,
		}),
	);

const lastPush = () => pushed.at(-1) as SyncPayload;

beforeEach(async () => {
	await setMergedLists({ highlights: true, glossary: true });
	pushed.length = 0;
	serverIds.current = new Set([B]);
	vi.mocked(takeInRevision).mockClear();
});

describe("pushRevision: the server records a revision before the device takes it in", () => {
	it("sends the new text with its map and every anchor counted in it, and takes it in once admitted", async () => {
		answer.current = stamped({ admittedRevisions: [{ bookId: B, contentRev: 4 }] });

		expect(await pushRevision(REVISE)).toEqual({ ok: true });

		const entry = lastPush().books.find((b) => b.bookId === B);
		expect(entry).toMatchObject({
			content: REVISE.content,
			contentRev: 4,
			contentHash: "new",
			revisionMap: { fromRev: 3, runs: REVISE.runs },
			wordPosition: 5,
			wordCount: 7,
		});
		expect(lastPush().highlights?.[0]).toMatchObject({ startWord: 4, endWord: 6 });
		expect(lastPush().highlights?.[0]).not.toHaveProperty("anchorSnapped");
		expect(lastPush().bookmarks?.[0]).toMatchObject({ word: 6 });
		expect(lastPush().readingGoals?.[0]).toMatchObject({ startWord: 1, planStartWord: 4 });
		expect(lastPush().readingSessions?.[0]).toMatchObject({ startWord: 1, endWord: 5 });
		expect(takeInRevision).toHaveBeenCalledWith(expect.objectContaining(REVISE), 4);
	});

	it("sends an identity revision with the text and every anchor where they were", async () => {
		answer.current = stamped({ admittedRevisions: [{ bookId: B, contentRev: 4 }] });
		const identity: BookRevise = {
			...REVISE,
			content: "one two three four five six",
			markup: "{}",
			wordCount: 6,
			contentHash: "old",
			runs: [{ from: 0, to: 0, length: 6 }],
			keepsText: true,
		};

		expect(await pushRevision(identity)).toEqual({ ok: true });

		expect(lastPush().books.find((b) => b.bookId === B)).toMatchObject({
			contentRev: 4,
			contentHash: "old",
			markup: "{}",
			revisionMap: { fromRev: 3, runs: identity.runs },
			wordPosition: 4,
		});
		expect(lastPush().highlights?.[0]).toMatchObject({ startWord: 3, endWord: 5 });
		expect(lastPush().bookmarks?.[0]).toMatchObject({ word: 5 });
	});

	it("reads a refusal reason it does not know as a refusal, keeping the push's other stamps", async () => {
		answer.current = stamped({
			refusedRevisions: [{ bookId: B, reason: "a-later-reason" }],
			books: [{ bookId: B, updatedAt: 900, metadataUpdatedAt: 900 }],
		});
		const { queries } = await import("../../db/queries");
		vi.mocked(queries.adoptBookStamps).mockClear();

		expect(await pushRevision(REVISE)).toEqual({ ok: false, reason: "refused" });
		expect(takeInRevision).not.toHaveBeenCalled();
		expect(queries.adoptBookStamps).toHaveBeenCalled();
	});

	it("passes the server's refusal on and takes nothing in", async () => {
		answer.current = stamped({ refusedRevisions: [{ bookId: B, reason: "shared-text" }] });
		expect(await pushRevision(REVISE)).toEqual({ ok: false, reason: "shared-text" });
		expect(takeInRevision).not.toHaveBeenCalled();
	});

	it("reports a full account as quota", async () => {
		const rejection: ContentQuotaExceeded = {
			error: "full",
			code: CONTENT_QUOTA_EXCEEDED,
			usedBytes: 10,
			quotaBytes: 10,
			rejectedContentBookIds: [B],
		};
		answer.current = () =>
			Promise.reject(new AuthedFetchError(413, JSON.stringify(rejection), rejection));
		expect(await pushRevision(REVISE)).toEqual({ ok: false, reason: "quota" });
		expect(takeInRevision).not.toHaveBeenCalled();
	});

	it("refuses as not-synced a book the push cannot carry, and takes nothing in", async () => {
		const { queries } = await import("../../db/queries");
		vi.mocked(queries.getBooksForSync).mockResolvedValueOnce([]);
		expect(await pushRevision(REVISE)).toEqual({ ok: false, reason: "not-synced" });
		expect(takeInRevision).not.toHaveBeenCalled();
	});

	it("throws when the push fails, and takes nothing in", async () => {
		answer.current = () => Promise.reject(new TypeError("Failed to fetch"));
		await expect(pushRevision(REVISE)).rejects.toThrow("Failed to fetch");
		expect(takeInRevision).not.toHaveBeenCalled();
	});

	it("leaves the book alone when the answer does not say the revision was recorded", async () => {
		answer.current = () => Promise.resolve(new Response(null, { status: 204 }));
		expect(await pushRevision(REVISE)).toEqual({ ok: false, reason: "unknown" });
		expect(takeInRevision).not.toHaveBeenCalled();
	});
});
