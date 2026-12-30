import type { SyncPayload, SyncResponse } from "@lesefluss/core";
import {
	CONNECTOR_SHARING_CAPABILITY,
	CONNECTORS_CAPABILITY,
	HIGHLIGHT_SHARES_CAPABILITY,
	SERVER_SYNC_CAPABILITIES,
} from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorRow } from "../../db/schema";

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

const local: ConnectorRow = {
	id: "0123456789abcdef",
	kind: "opds",
	label: "Home library",
	displayHost: "nas.local",
	plainHttp: true,
	deleted: false,
	createdAt: 1_000,
	updatedAt: 1_000,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
};
let localRows: ConnectorRow[] = [local];

const upsertConnectors = vi.fn(async (_rows: ConnectorRow[]) => {});
const hardDeleteConnectors = vi.fn(async (_ids: string[]) => {});
const deleteConnectorConfig = vi.fn(async (_id: string) => {});
vi.mock("../../connectors/secrets", () => ({
	deleteConnectorConfig: (id: string) => deleteConnectorConfig(id),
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
		getAllConnectorsForSync: vi.fn(async () => localRows),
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
		upsertConnectors: (rows: ConnectorRow[]) => upsertConnectors(rows),
		hardDeleteConnectors: (ids: string[]) => hardDeleteConnectors(ids),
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

const { pullSync, pushSync } = await import("../index");
const { getServerSharesConnectors, getServerSharesHighlights } = await import("../server-shares");
const { recordServerTime } = await import("../server-clock");
// A clock compared with the server's already, so a push does not pull first.
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

beforeEach(() => {
	preferenceStore.clear();
	pushed.length = 0;
	upsertConnectors.mockClear();
	hardDeleteConnectors.mockClear();
	deleteConnectorConfig.mockReset();
	deleteConnectorConfig.mockResolvedValue(undefined);
	localRows = [local];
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

describe("connections in a sync round", () => {
	it("Share shows only after a pull from a server that relays to other accounts (LESE-368)", async () => {
		expect(await getServerSharesConnectors()).toBe(false);
		pullResponse.serverCapabilities = [...SERVER_SYNC_CAPABILITIES, CONNECTOR_SHARING_CAPABILITY];
		await pullSync();
		expect(await getServerSharesConnectors()).toBe(true);
		pullResponse.serverCapabilities = SERVER_SYNC_CAPABILITIES.filter(
			(c) => c !== CONNECTOR_SHARING_CAPABILITY,
		);
		await pullSync();
		expect(await getServerSharesConnectors()).toBe(false);
	});

	it("friends see highlight sharing only after a pull from a server that has it (LESE-421.1)", async () => {
		expect(await getServerSharesHighlights()).toBeNull();
		pullResponse.serverCapabilities = [...SERVER_SYNC_CAPABILITIES];
		await pullSync();
		expect(await getServerSharesHighlights()).toBe(true);
		pullResponse.serverCapabilities = SERVER_SYNC_CAPABILITIES.filter(
			(c) => c !== HIGHLIGHT_SHARES_CAPABILITY,
		);
		await pullSync();
		expect(await getServerSharesHighlights()).toBe(false);
	});

	it("go out only after a pull from a server that takes them", async () => {
		pullResponse.serverCapabilities = SERVER_SYNC_CAPABILITIES.filter(
			(c) => c !== CONNECTORS_CAPABILITY,
		);
		await pullSync();
		await pushSync(new Set());
		expect(pushed[0]).not.toHaveProperty("connectors");

		pullResponse.serverCapabilities = [...SERVER_SYNC_CAPABILITIES];
		await pullSync();
		await pushSync(new Set());
		expect(pushed[1]?.connectors).toEqual([
			{
				connectorId: local.id,
				kind: "opds",
				label: "Home library",
				displayHost: "nas.local",
				plainHttp: true,
				deleted: false,
				createdAt: 1_000,
				updatedAt: 1_000,
			},
		]);
	});

	it("a removal on another device deletes this device's keys and the row", async () => {
		pullResponse.connectors = [{ ...pushedShape(local), deleted: true, updatedAt: 3_000 }];
		await pullSync();
		expect(deleteConnectorConfig).toHaveBeenCalledWith(local.id);
		expect(hardDeleteConnectors).toHaveBeenCalledWith([local.id]);
	});

	it("a key file that cannot be deleted does not fail the pull", async () => {
		deleteConnectorConfig.mockRejectedValue(new Error("STORE_FAILED"));
		pullResponse.connectors = [{ ...pushedShape(local), deleted: true, updatedAt: 3_000 }];
		await expect(pullSync()).resolves.not.toThrow();
		expect(hardDeleteConnectors).toHaveBeenCalledWith([local.id]);
	});

	it("a pull from a server without them leaves local connections and keys alone", async () => {
		await pullSync();
		expect(upsertConnectors).not.toHaveBeenCalled();
		expect(hardDeleteConnectors).not.toHaveBeenCalled();
		expect(deleteConnectorConfig).not.toHaveBeenCalled();
	});
});

function pushedShape(row: ConnectorRow) {
	const { id, ...rest } = row;
	return { connectorId: id, ...rest };
}
