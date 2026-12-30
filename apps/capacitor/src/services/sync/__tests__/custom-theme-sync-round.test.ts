import type { SyncPayload, SyncResponse } from "@lesefluss/core";
import { SERVER_SYNC_CAPABILITIES } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomThemeRow } from "../../db/schema";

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

const dusk: CustomThemeRow = {
	id: "custom:0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
	name: "Dusk",
	mode: "dark",
	background: "#101418",
	foreground: "#e6e1d8",
	surface: "#1a2026",
	accent: "#7fb0d8",
	deleted: false,
	createdAt: 1_000,
	updatedAt: 2_000,
};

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
		getAllCustomThemesForSync: vi.fn(async () => [dusk]),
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

const pushed: SyncPayload[] = [];
let pullResponse: SyncResponse;
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (_path: string, options?: { body?: string }) => {
		if (options?.body) {
			pushed.push(JSON.parse(options.body));
			return new Response(null, { status: 204 });
		}
		return Response.json(pullResponse);
	}),
}));

const { pushSync } = await import("../index");
const { recordServerTime } = await import("../server-clock");
// A clock compared with the server's already, so a push does not pull first.
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

beforeEach(() => {
	preferenceStore.clear();
	pushed.length = 0;
	pullResponse = {
		books: [],
		settings: null,
		highlights: [],
		glossaryEntries: [],
		series: [],
		readingSessions: [],
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
		contentBookIds: [],
	};
});

describe("custom themes in a sync round", () => {
	it("a push carries this device's custom themes", async () => {
		await pushSync(new Set());
		expect(pushed[0]?.customThemes).toEqual([
			{
				themeId: dusk.id,
				name: "Dusk",
				mode: "dark",
				colors: {
					background: "#101418",
					foreground: "#e6e1d8",
					surface: "#1a2026",
					accent: "#7fb0d8",
				},
				deleted: false,
				createdAt: 1_000,
				updatedAt: 2_000,
			},
		]);
	});
});
