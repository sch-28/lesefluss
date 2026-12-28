import {
	SERVER_SYNC_CAPABILITIES,
	type SyncPayload,
	type SyncResponse,
	wordPos,
} from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, GlossaryEntry, Highlight } from "../../db/schema";

// LESE-248: a sync toggle that is off sends no list, which the server reads as
// "nothing to say", never as "delete them all".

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
}));

const makeBook = (id: string) =>
	({
		id,
		title: id,
		author: null,
		size: 10,
		wordCount: 1000,
		wordPosition: wordPos(0),
		seriesId: null,
		deleted: false,
		updatedAt: 1_000,
		metadataUpdatedAt: 1_000,
		addedAt: 1_000,
		lastRead: null,
		finishedAt: null,
		originKey: null,
	}) as unknown as Book;

const highlight = {
	id: "h1",
	bookId: "deadbeef",
	startWord: wordPos(0),
	startCharInWord: 0,
	endWord: wordPos(0),
	endCharInWord: 0,
	color: "yellow",
	note: null,
	text: "x",
	createdAt: 1_000,
	updatedAt: 1_000,
} as unknown as Highlight;

const entry = {
	id: "e1",
	bookId: null,
	label: "Ishmael",
	notes: null,
	color: "blue",
	hideMarker: false,
	image: null,
	createdAt: 1_000,
	updatedAt: 1_000,
} as unknown as GlossaryEntry;

const settings = { syncHighlights: true, syncGlossary: true, syncStats: false, updatedAt: 0 };
let books: Book[] = [makeBook("deadbeef")];

vi.mock("../../db/queries", () => ({
	queries: {
		getBooksForSync: vi.fn(async () => books),
		getSettings: vi.fn(async () => settings),
		getAllHighlights: vi.fn(async () => [highlight]),
		getAllEntries: vi.fn(async () => [entry]),
		getSeriesForSync: vi.fn(async () => []),
		getReadingSessionsSince: vi.fn(async () => []),
		getSpeedTests: vi.fn(async () => []),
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
		upsertReadingSessions: vi.fn(async () => {}),
		resolveActiveGoalConflicts: vi.fn(async () => {}),
		completeFinishedGoals: vi.fn(async () => {}),
	},
}));

type Call = { path: string; method: string; headers: Record<string, string>; body?: string };
const calls: Call[] = [];
const pullResponse: SyncResponse = {
	books: [],
	settings: null,
	highlights: [],
	glossaryEntries: [],
	series: [],
	readingSessions: [],
	serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
	contentBookIds: [],
};
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(
		async (
			path: string,
			options?: { body?: string; method?: string; headers?: Record<string, string> },
		) => {
			calls.push({
				path,
				method: options?.method ?? "GET",
				headers: options?.headers ?? {},
				body: options?.body,
			});
			if (path.startsWith("/api/sync?") || path.startsWith("/api/sync/pull")) {
				return Response.json(pullResponse);
			}
			return new Response(null, { status: 204 });
		},
	),
}));

const { pullSync, pushSync } = await import("../index");
const { recordServerTime } = await import("../server-clock");
const { clearMergedLists, forgetTurnedOffLists, setMergedLists } = await import("../merged-lists");
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

const lastPush = () => {
	const push = calls.filter((c) => c.path === "/api/sync" && c.method === "POST").at(-1);
	return push?.body === undefined ? undefined : (JSON.parse(push.body) as SyncPayload);
};

beforeEach(async () => {
	calls.length = 0;
	await setMergedLists({ highlights: true, glossary: true });
	settings.syncHighlights = true;
	settings.syncGlossary = true;
	books = [makeBook("deadbeef")];
});

describe("a push with a sync toggle off", () => {
	it("carries both lists with the toggles on", async () => {
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()?.highlights?.map((h) => h.highlightId)).toEqual(["h1"]);
		expect(lastPush()?.glossaryEntries?.map((e) => e.entryId)).toEqual(["e1"]);
	});

	it("leaves the highlights field out with highlight sync off", async () => {
		settings.syncHighlights = false;
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()).toBeDefined();
		expect(lastPush()).not.toHaveProperty("highlights");
		expect(lastPush()?.glossaryEntries).toHaveLength(1);
	});

	it("leaves the glossary field out with glossary sync off", async () => {
		settings.syncGlossary = false;
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()).toBeDefined();
		expect(lastPush()).not.toHaveProperty("glossaryEntries");
		expect(lastPush()?.highlights).toHaveLength(1);
	});
});

describe("a push before a pull merged the account's lists", () => {
	it("leaves both lists out on a device that never pulled them", async () => {
		await clearMergedLists();
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()).toBeDefined();
		expect(lastPush()).not.toHaveProperty("highlights");
		expect(lastPush()).not.toHaveProperty("glossaryEntries");
	});

	it("leaves a list out after a toggle went on until a pull with it on merged", async () => {
		settings.syncHighlights = false;
		await pullSync();
		settings.syncHighlights = true;
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()).not.toHaveProperty("highlights");
		expect(lastPush()?.glossaryEntries).toHaveLength(1);

		await pullSync();
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()?.highlights).toHaveLength(1);
	});
});

describe("a toggle turned off and on again before a pull", () => {
	it("leaves its list out: what other devices added meanwhile was not merged", async () => {
		await forgetTurnedOffLists({ syncHighlights: false });
		await pushSync(new Set(["deadbeef"]));
		expect(lastPush()).not.toHaveProperty("highlights");
		expect(lastPush()?.glossaryEntries).toHaveLength(1);
	});
});

describe("a pull's have-lists", () => {
	it("go in the headers of a GET for a small library", async () => {
		await pullSync();
		const pull = calls.find((c) => c.path.startsWith("/api/sync"));
		expect(pull?.method).toBe("GET");
		expect(pull?.headers["X-Sync-Have"]).toBe("deadbeef");
	});

	it("go in the body of POST /api/sync/pull once they outgrow a header", async () => {
		books = Array.from({ length: 900 }, (_, i) => makeBook(i.toString(16).padStart(8, "0")));
		await pullSync();
		const pull = calls.find((c) => c.path.startsWith("/api/sync"));
		expect(pull?.path).toBe("/api/sync/pull?sessionTombstonesSince=0");
		expect(pull?.method).toBe("POST");
		expect(pull?.headers).not.toHaveProperty("X-Sync-Have");
		const body = JSON.parse(pull?.body ?? "{}") as { have: string[]; haveRevs: string };
		expect(body.have).toHaveLength(900);
		expect(typeof body.haveRevs).toBe("string");
	});

	it("go in the body once several hundred revised books outgrow a header, though the ids fit", async () => {
		books = Array.from({ length: 300 }, (_, i) => ({
			...makeBook(i.toString(16).padStart(8, "0")),
			contentRev: 3,
			contentHash: "abcdef0123456789",
		})) as Book[];
		await pullSync();
		const pull = calls.find((c) => c.path.startsWith("/api/sync"));
		expect(pull?.method).toBe("POST");
		const body = JSON.parse(pull?.body ?? "{}") as { have: string[]; haveRevs: string };
		expect(body.have.join(",").length).toBeLessThan(6 * 1024);
		expect(body.haveRevs.split(",")).toHaveLength(300);
	});
});
