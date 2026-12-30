import { wordPos } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../db/schema";

// LESE-397.4: a moved book's old copies are freed only for a place the push
// carried with its revision, a cleared place as null.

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

const runPendingRemovals = vi.hoisted(() =>
	vi.fn(async (_pushed: Map<string, string | null>) => {}),
);
const finishPendingLeaves = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../files/pending-removals", () => ({ runPendingRemovals }));
vi.mock("../../files/move-out", () => ({ finishPendingLeaves }));

const settings = { syncHighlights: false, syncGlossary: false, syncStats: false, updatedAt: 0 };
let books: Book[] = [];

vi.mock("../../db/queries", () => ({
	queries: {
		getBooksForSync: vi.fn(async () => books),
		getSettings: vi.fn(async () => settings),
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
		upsertReadingSessions: vi.fn(async () => {}),
		resolveActiveGoalConflicts: vi.fn(async () => {}),
		completeFinishedGoals: vi.fn(async () => {}),
	},
}));

/** The server's answer to the push: the books whose pushed place it kept. */
const server = vi.hoisted(() => ({ placed: null as string[] | null, pushed: [] as unknown[] }));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (_url: string, init?: RequestInit) => {
		if (typeof init?.body === "string") server.pushed.push(JSON.parse(init.body));
		if (!server.placed) return new Response(null, { status: 204 });
		return Response.json({
			books: [],
			settingsUpdatedAt: null,
			placedBookIds: server.placed,
		});
	}),
}));

const { pushSync, _setServerMovesPlacesForTests } = await import("../index");
const { Preferences } = await import("@capacitor/preferences");
const { recordServerTime } = await import("../server-clock");
recordServerTime({ serverTime: 0, sentAt: 0, receivedAt: 0 });

beforeEach(() => {
	server.placed = null;
	server.pushed = [];
	runPendingRemovals.mockClear();
	finishPendingLeaves.mockClear();
	_setServerMovesPlacesForTests(true);
});

describe("old copies after a push", () => {
	it("are freed only for places the server kept, a cleared one as null", async () => {
		server.placed = ["aaaaaaaa", "bbbbbbbb", "cccccccc"];
		books = [
			{ ...makeBook("aaaaaaaa"), sourceConnectorId: "c1", sourcePath: "a.cbz", placeUpdatedAt: 5 },
			{ ...makeBook("bbbbbbbb"), sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 6 },
			{ ...makeBook("cccccccc"), sourceConnectorId: "c1", sourcePath: "c.cbz", placeUpdatedAt: 0 },
		] as Book[];
		await pushSync(new Set(books.map((b) => b.id)));
		await vi.waitFor(() => expect(runPendingRemovals).toHaveBeenCalledTimes(1));
		expect(runPendingRemovals.mock.calls[0][0]).toEqual(
			new Map([
				["aaaaaaaa", "c1"],
				["bbbbbbbb", null],
			]),
		);
		await vi.waitFor(() => expect(finishPendingLeaves).toHaveBeenCalledTimes(1));
	});

	it("are not freed by a push to a server that keeps the first place", async () => {
		_setServerMovesPlacesForTests(false);
		books = [
			{ ...makeBook("aaaaaaaa"), sourceConnectorId: "c1", sourcePath: "a.cbz", placeUpdatedAt: 5 },
		] as Book[];
		await pushSync(new Set(["aaaaaaaa"]));
		await vi.waitFor(() => expect(runPendingRemovals).toHaveBeenCalledTimes(1));
		expect(runPendingRemovals.mock.calls[0][0]).toEqual(new Map());
	});

	it("are not freed when the server keeps another device's newer place (LESE-413.2)", async () => {
		server.placed = ["bbbbbbbb"];
		books = [
			{ ...makeBook("aaaaaaaa"), sourceConnectorId: "c1", sourcePath: "a.cbz", placeUpdatedAt: 5 },
			{ ...makeBook("bbbbbbbb"), sourceConnectorId: "c1", sourcePath: "b.cbz", placeUpdatedAt: 5 },
		] as Book[];
		await pushSync(new Set(["aaaaaaaa", "bbbbbbbb"]));
		await vi.waitFor(() => expect(runPendingRemovals).toHaveBeenCalledTimes(1));
		expect(runPendingRemovals.mock.calls[0][0]).toEqual(new Map([["bbbbbbbb", "c1"]]));
	});

	it("are not freed by a server that does not say which places it kept", async () => {
		books = [
			{ ...makeBook("aaaaaaaa"), sourceConnectorId: "c1", sourcePath: "a.cbz", placeUpdatedAt: 5 },
		] as Book[];
		await pushSync(new Set(["aaaaaaaa"]));
		await vi.waitFor(() => expect(runPendingRemovals).toHaveBeenCalledTimes(1));
		expect(runPendingRemovals.mock.calls[0][0]).toEqual(new Map());
	});
});

describe("a push before the first pull since start (LESE-413.2)", () => {
	it("sends the place revision the last run's pull allowed", async () => {
		await Preferences.set({ key: "sync_server_moves_places", value: "1" });
		_setServerMovesPlacesForTests(null);
		server.placed = ["aaaaaaaa"];
		books = [
			{ ...makeBook("aaaaaaaa"), sourceConnectorId: "c1", sourcePath: "a.cbz", placeUpdatedAt: 5 },
		] as Book[];
		await pushSync(new Set(["aaaaaaaa"]));
		const sent = server.pushed.at(-1) as { books: { bookId: string; placeUpdatedAt?: number }[] };
		expect(sent.books.find((b) => b.bookId === "aaaaaaaa")?.placeUpdatedAt).toBe(5);
		await vi.waitFor(() => expect(runPendingRemovals).toHaveBeenCalledTimes(1));
		expect(runPendingRemovals.mock.calls[0][0]).toEqual(new Map([["aaaaaaaa", "c1"]]));
	});
});
