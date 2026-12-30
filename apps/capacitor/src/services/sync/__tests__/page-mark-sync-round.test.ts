import type { SyncResponse } from "@lesefluss/core";
import { PAGE_MARKS_CAPABILITY, SERVER_SYNC_CAPABILITIES } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const preferenceStore = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
	},
}));

vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));

vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => true),
}));

vi.mock("../../db/queries", () => ({
	queries: {
		getBooksForSync: vi.fn(async () => []),
		getSettings: vi.fn(async () => ({
			syncHighlights: false,
			syncGlossary: false,
			syncStats: false,
		})),
		getAllHighlights: vi.fn(async () => []),
		getAllEntries: vi.fn(async () => []),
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
		upsertGoals: vi.fn(async () => {}),
		hardDeleteGoals: vi.fn(async () => {}),
		resolveActiveGoalConflicts: vi.fn(async () => {}),
		completeFinishedGoals: vi.fn(async () => {}),
		upsertReadingSessions: vi.fn(async () => {}),
	},
}));

const pullPageMarks = vi.fn(async () => {});
const pushPageMarks = vi.fn(async () => {});
vi.mock("../page-mark-sync", () => ({ pullPageMarks, pushPageMarks }));

let pullResponse: SyncResponse;
const asked: string[] = [];
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (path: string, options?: { body?: string }) => {
		asked.push(path);
		if (options?.body) return new Response(null, { status: 204 });
		return Response.json(pullResponse);
	}),
}));

const { pullSync, pushSync } = await import("../index");
const { recordServerTime } = await import("../server-clock");
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

const response = (serverCapabilities: string[]): SyncResponse => ({
	books: [],
	settings: null,
	highlights: [],
	glossaryEntries: [],
	series: [],
	readingSessions: [],
	serverCapabilities,
	contentBookIds: [],
});

beforeEach(() => {
	preferenceStore.clear();
	pullPageMarks.mockClear();
	pushPageMarks.mockClear();
});

describe("page marks in a sync round (LESE-297)", () => {
	it("a server that takes page marks gets them pulled and pushed", async () => {
		pullResponse = response([...SERVER_SYNC_CAPABILITIES]);
		await pullSync();
		await pushSync(new Set());
		expect(pullPageMarks).toHaveBeenCalledOnce();
		expect(pushPageMarks).toHaveBeenCalledOnce();
	});

	it("a server that pre-dates page marks is never asked for them", async () => {
		pullResponse = response(SERVER_SYNC_CAPABILITIES.filter((c) => c !== PAGE_MARKS_CAPABILITY));
		await pullSync();
		await pushSync(new Set());
		expect(pullPageMarks).not.toHaveBeenCalled();
		expect(pushPageMarks).not.toHaveBeenCalled();
	});
});
