import { SYNC_CAPABILITIES_HEADER, type SyncPushStamps } from "@lesefluss/core";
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
	// Push behaviour under test, past the gate that waits for this sign-in's first pull.
	hasCompletedPull: () => true,
	hasAdoptedServerSettings: vi.fn(async () => true),
}));

const FAST = 9_000_000;
const CLAMPED = 2_000_000;

const { book, adoptBookStamps, adoptSettingsStamp } = vi.hoisted(() => ({
	book: {
		id: "b1",
		title: "Book",
		author: null,
		fileFormat: "epub",
		size: 1,
		wordCount: 1000,
		wordPosition: 100,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 9_000_000,
		metadataUpdatedAt: 9_000_000,
	},
	adoptBookStamps: vi.fn(async () => {}),
	adoptSettingsStamp: vi.fn(async () => {}),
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
			updatedAt: 9_000_000,
		})),
		getAllHighlights: vi.fn(async () => []),
		getAllEntries: vi.fn(async () => []),
		getSeriesForSync: vi.fn(async () => []),
		getAllGoalsForSync: vi.fn(async () => []),
		getAllCollectionsForSync: vi.fn(async () => []),
		getAllCollectionBooksForSync: vi.fn(async () => []),
		getAllCollectionEntriesForSync: vi.fn(async () => []),
		getAllConnectorsForSync: vi.fn(async () => []),
		getAllCustomThemesForSync: vi.fn(async () => []),
		getAllSavedMixesForSync: vi.fn(async () => []),
		getAllSmartShelvesForSync: vi.fn(async () => []),
		getAllBookmarksForSync: vi.fn(async () => []),
		getAllWishlistForSync: vi.fn(async () => []),
		getReadingSessionsSince: vi.fn(async () => []),
		getSpeedTests: vi.fn(async () => []),
		adoptBookStamps,
		adoptSettingsStamp,
	},
}));

const { reportEvent } = vi.hoisted(() => ({ reportEvent: vi.fn() }));
vi.mock("../../telemetry", () => ({ reportEvent }));

const { answer } = vi.hoisted(() => ({ answer: { current: (): Response => new Response() } }));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async () => answer.current()),
}));

import { decideExternalPosition } from "../../../pages/reader/external-position";
import { AuthedFetchError, authedFetch } from "../../authed-fetch";
import { bookKeys } from "../../db/hooks/query-keys";
import { queries } from "../../db/queries";
import type { Book } from "../../db/schema";
import { isOwnRevision, onLoweredRevision } from "../../position-revisions";
import { queryClient } from "../../query-client";
import { _setServerTakesCollectionEntriesForTests, pushSync } from "../index";
import { recordServerTime } from "../server-clock";

// A clock compared with the server's already, so a push does not pull first.
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

const stamps: SyncPushStamps = {
	books: [{ bookId: "b1", updatedAt: CLAMPED, metadataUpdatedAt: CLAMPED }],
	settingsUpdatedAt: CLAMPED,
};

beforeEach(() => {
	adoptBookStamps.mockClear();
	adoptSettingsStamp.mockClear();
	queryClient.clear();
});

function cacheBook(cached: Book): void {
	queryClient.setQueryData(bookKeys.detail(cached.id), cached);
	queryClient.setQueryData(bookKeys.all, { books: [cached], covers: new Map() });
	queryClient.setQueryData(bookKeys.allIncludingChapters, [cached]);
}

function cachedStamps(): unknown[] {
	const detail = queryClient.getQueryData<Book>(bookKeys.detail("b1"));
	const list = queryClient.getQueryData<{ books: Book[] }>(bookKeys.all);
	const all = queryClient.getQueryData<Book[]>(bookKeys.allIncludingChapters);
	return [detail, list?.books[0], all?.[0]].map((row) =>
		row ? [row.updatedAt, row.metadataUpdatedAt] : null,
	);
}

describe("push from a clock running ahead", () => {
	it("adopts the stamps the server clamped the push to", async () => {
		answer.current = () => Response.json(stamps);
		await pushSync(new Set(["b1"]));
		expect(adoptBookStamps).toHaveBeenCalledWith(
			"b1",
			expect.objectContaining({ updatedAt: FAST, metadataUpdatedAt: FAST }),
			stamps.books[0],
		);
		expect(adoptSettingsStamp).toHaveBeenCalledWith(FAST, CLAMPED);
	});

	it("tells an open reader its position revision went down", async () => {
		const lowered: unknown[] = [];
		const off = onLoweredRevision((...args) => lowered.push(args));
		answer.current = () => Response.json(stamps);
		await pushSync(new Set(["b1"]));
		off();
		expect(lowered).toEqual([["b1", FAST, CLAMPED]]);
	});

	it("lowers the cached library rows too, so a reader opened from them seeds the adopted stamp", async () => {
		cacheBook(book as unknown as Book);
		answer.current = () => Response.json(stamps);
		await pushSync(new Set(["b1"]));
		expect(cachedStamps()).toEqual(Array(3).fill([CLAMPED, CLAMPED]));
	});

	it("keeps a cached stamp that is no longer the pushed one", async () => {
		const SAVED_DURING_PUSH = FAST + 1;
		cacheBook({ ...book, updatedAt: SAVED_DURING_PUSH } as unknown as Book);
		answer.current = () => Response.json(stamps);
		await pushSync(new Set(["b1"]));
		expect(cachedStamps()).toEqual(Array(3).fill([SAVED_DURING_PUSH, CLAMPED]));
	});

	it("lets a reopened book take another device's newer position", async () => {
		cacheBook(book as unknown as Book);
		answer.current = () => Response.json(stamps);
		await pushSync(new Set(["b1"]));

		// The library's onOpen seeds the reader's detail entry from this list row.
		const seed = queryClient.getQueryData<{ books: Book[] }>(bookKeys.all)?.books[0];
		const OTHER_DEVICE = CLAMPED + 1_000;
		const decision = decideExternalPosition(
			{ wordPosition: 500, updatedAt: OTHER_DEVICE },
			{
				seenRev: seed?.updatedAt ?? 0,
				isOwnRevision: (rev) => isOwnRevision("b1", rev),
				ourWord: seed?.wordPosition ?? null,
				hasLocalMove: false,
				isRsvpPlaying: false,
				isReadAloudPlaying: false,
				isSkippedForPlaybackSave: false,
			},
		);
		expect(decision).toBe("adopt");
	});

	it("adopts them from a quota 413 too, where the rest of the push was committed", async () => {
		const body = {
			error: "Storage quota exceeded",
			code: "content_quota_exceeded",
			rejectedContentBookIds: [],
			usedBytes: 0,
			quotaBytes: 0,
			stamps,
		};
		answer.current = () => {
			throw new AuthedFetchError(413, JSON.stringify(body), body);
		};
		await pushSync(new Set(["b1"]));
		expect(adoptBookStamps).toHaveBeenCalledTimes(1);
	});
});

describe("push of a book the server could not place", () => {
	const session = (id: string, updatedAt: number) => ({
		id,
		bookId: "deadbeef",
		mode: "scroll",
		startedAt: updatedAt - 1_000,
		endedAt: updatedAt,
		durationMs: 1_000,
		wordsRead: 10,
		startWord: 0,
		endWord: 10,
		furthestWord: 10,
		wpmAvg: null,
		fontSize: null,
		segmentWpm: null,
		updatedAt,
	});

	it("offers the book's sittings again on the next push, until one places them", async () => {
		const { Preferences } = await import("@capacitor/preferences");
		const { queries } = await import("../../db/queries");
		const { SESSIONS_PUSHED_KEY } = await import("../session");
		await Preferences.remove({ key: SESSIONS_PUSHED_KEY });
		vi.mocked(queries.getReadingSessionsSince).mockImplementation(
			async (since: number) =>
				[session("s1", 1_000), session("s2", 2_000)].filter((s) => s.updatedAt >= since) as never,
		);
		const watermark = async () => (await Preferences.get({ key: SESSIONS_PUSHED_KEY })).value;

		answer.current = () =>
			Response.json({ books: [], settingsUpdatedAt: null, unplacedAnchorBookIds: ["deadbeef"] });
		await pushSync(new Set(["b1"]));
		expect(await watermark()).toBe("1000");

		answer.current = () => new Response(null, { status: 204 });
		await pushSync(new Set(["b1"]));
		const body = JSON.parse(String(vi.mocked(authedFetch).mock.calls.at(-1)?.[1]?.body));
		expect(body.readingSessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([
			"s1",
			"s2",
		]);
		expect(await watermark()).toBe("2000");
		vi.mocked(queries.getReadingSessionsSince).mockImplementation(async () => []);
	});
});

describe("push from a correct clock, or to an older server", () => {
	it("lists what this build reads, so the server knows which revisions it may remap", async () => {
		vi.mocked(authedFetch).mockClear();
		answer.current = () => new Response(null, { status: 204 });
		await pushSync(new Set(["b1"]));
		const [, init] = vi.mocked(authedFetch).mock.calls[0];
		expect(new Headers(init?.headers).get(SYNC_CAPABILITIES_HEADER)).toBe(
			"tokenizer:v2,book-revisions,book-format:v1,page-books:v1,page-marks:v1,collection-entries:v1,connectors:v1,folder-watch:v1,page-comments:v1,storage-copies,original-formats:v2,pictures:v1",
		);
	});

	it("changes no stamp on a 204", async () => {
		answer.current = () => new Response(null, { status: 204 });
		await pushSync(new Set(["b1"]));
		expect(adoptBookStamps).not.toHaveBeenCalled();
		expect(adoptSettingsStamp).not.toHaveBeenCalled();
	});

	it("ignores an answer it cannot read", async () => {
		answer.current = () => Response.json({ books: "nope" });
		await pushSync(new Set(["b1"]));
		expect(adoptBookStamps).not.toHaveBeenCalled();
		expect(adoptSettingsStamp).not.toHaveBeenCalled();
	});
});

describe("push of missing collection entries", () => {
	const pushedEntries = async () => {
		vi.mocked(authedFetch).mockClear();
		vi.mocked(queries.getAllCollectionEntriesForSync).mockResolvedValueOnce([
			{
				id: "e000000000000001",
				collectionId: "c1",
				title: "Dune",
				author: null,
				bookSeriesName: null,
				bookSeriesNumber: null,
				bookSeriesVolume: null,
				seriesIndex: 2,
				position: null,
				sourceSha256: null,
				linkedBookId: null,
				deleted: false,
				createdAt: 1,
				updatedAt: 1,
			},
		]);
		answer.current = () => new Response(null, { status: 204 });
		await pushSync(new Set(["b1"]));
		const [, init] = vi.mocked(authedFetch).mock.calls[0];
		return JSON.parse(String(init?.body)).collectionEntries;
	};

	it("sends none to a server that does not say it takes them", async () => {
		_setServerTakesCollectionEntriesForTests(false);
		expect(await pushedEntries()).toBeUndefined();
	});

	it("sends them to one that does", async () => {
		_setServerTakesCollectionEntriesForTests(true);
		try {
			expect(await pushedEntries()).toEqual([
				expect.objectContaining({ entryId: "e000000000000001", seriesIndex: 2 }),
			]);
		} finally {
			_setServerTakesCollectionEntriesForTests(false);
		}
	});
});

describe("push of a position the server holds a newer one of", () => {
	it("pulls, so the newer word comes through the merge and the reader's decision", async () => {
		vi.mocked(authedFetch).mockClear();
		answer.current = () => Response.json({ ...stamps, stalePositionBookIds: ["b1"] });
		await pushSync(new Set(["b1"]));
		await vi.waitFor(() => expect(authedFetch).toHaveBeenCalledTimes(2));
		const [path, init] = vi.mocked(authedFetch).mock.calls[1];
		expect(path).toMatch(/^\/api\/sync\?/);
		expect(init?.method ?? "GET").toBe("GET");
	});

	it("does not pull when every position landed", async () => {
		vi.mocked(authedFetch).mockClear();
		answer.current = () => Response.json(stamps);
		await pushSync(new Set(["b1"]));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(authedFetch).toHaveBeenCalledTimes(1);
	});
});

describe("push of a position past the end of its text", () => {
	it("reports the server's rejection", async () => {
		reportEvent.mockClear();
		answer.current = () => Response.json({ ...stamps, rejectedPositionBookIds: ["b1"] });
		await pushSync(new Set(["b1"]));
		expect(reportEvent).toHaveBeenCalledWith("position_rejected_by_server", {
			extra: { books: 1 },
		});
	});
});
