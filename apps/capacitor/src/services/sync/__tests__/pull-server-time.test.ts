import {
	SERVER_SYNC_CAPABILITIES,
	SYNC_CAPABILITIES_HEADER,
	type SyncResponse,
} from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const HOUR = 60 * 60_000;

vi.mock("../apply-snapshot", async (importOriginal) => {
	const original = await importOriginal<typeof import("../apply-snapshot")>();
	return { ...original, applySnapshot: vi.fn(original.applySnapshot) };
});

vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));

vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => true),
}));

vi.mock("../../db/queries", () => ({
	queries: {
		getBooksForSync: vi.fn(async () => []),
		getAllEntries: vi.fn(async () => []),
		getSettings: vi.fn(async () => ({
			syncHighlights: false,
			syncGlossary: false,
			syncStats: false,
			updatedAt: 0,
		})),
		getSeriesForSync: vi.fn(async () => []),
		getAllGoalsForSync: vi.fn(async () => []),
		upsertGoals: vi.fn(async () => {}),
		hardDeleteGoals: vi.fn(async () => {}),
		resolveActiveGoalConflicts: vi.fn(async () => {}),
		completeFinishedGoals: vi.fn(async () => {}),
		shiftBookStamps: vi.fn(async () => [
			{
				id: "b1",
				before: { updatedAt: 5 * HOUR, metadataUpdatedAt: 5 * HOUR, seriesUpdatedAt: 0 },
				after: { updatedAt: 4 * HOUR, metadataUpdatedAt: 4 * HOUR, seriesUpdatedAt: 0 },
			},
		]),
		shiftSettingsStamp: vi.fn(async () => {}),
	},
}));

const SERVER = Date.UTC(2026, 10, 6, 10);

let pullResponse: SyncResponse;
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async () => Response.json(pullResponse)),
}));

const { _resetUnmeasuredPushWaitsForTests, fullSync, pullSync, pushSync } = await import(
	"../index"
);
const { Preferences } = await import("@capacitor/preferences");
const { queries } = await import("../../db/queries");
const { applySnapshot } = await import("../apply-snapshot");
const { onLoweredRevision } = await import("../../position-revisions");
const { authedFetch } = await import("../../authed-fetch");
const { _resetForTests, serverClockOffset } = await import("../server-clock");

beforeEach(() => {
	preferenceStore.clear();
	_resetForTests();
	_resetUnmeasuredPushWaitsForTests();
	vi.useFakeTimers({ toFake: ["Date", "performance"] });
	vi.setSystemTime(SERVER + HOUR);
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

afterEach(() => {
	vi.useRealTimers();
	vi.mocked(authedFetch).mockClear();
	vi.mocked(queries.shiftBookStamps).mockClear();
	vi.mocked(queries.shiftSettingsStamp).mockClear();
});

describe("the pull", () => {
	it("measures the clock offset from the server's time", async () => {
		pullResponse.serverTime = SERVER;
		await pullSync();
		expect(serverClockOffset()).toBe(-HOUR);
	});

	it("lists what this build reads, so the server can withhold what it cannot", async () => {
		await pullSync();
		const [, init] = vi.mocked(authedFetch).mock.calls[0];
		expect(new Headers(init?.headers).get(SYNC_CAPABILITIES_HEADER)).toBe(
			"tokenizer:v2,book-revisions,book-format:v1,page-books:v1,page-marks:v1,collection-entries:v1,connectors:v1,folder-watch:v1,page-comments:v1,storage-copies,original-formats:v2,pictures:v1",
		);
	});

	it("leaves the offset alone when the server sends no time", async () => {
		await pullSync();
		expect(serverClockOffset()).toBe(0);
	});
});

describe("the first pull from a clock running ahead", () => {
	it("moves the stamps made so far back by the offset, before the merge", async () => {
		pullResponse.serverTime = SERVER;
		const lowered: unknown[] = [];
		const off = onLoweredRevision((...args) => lowered.push(args));
		await pullSync();
		off();
		expect(queries.shiftBookStamps).toHaveBeenCalledWith(-HOUR);
		expect(queries.shiftSettingsStamp).toHaveBeenCalledWith(-HOUR);
		expect(lowered).toEqual([["b1", 5 * HOUR, 4 * HOUR]]);
		expect(serverClockOffset()).toBe(-HOUR);
	});

	it("merges against the books as they are after the move", async () => {
		const ahead = { id: "b1", updatedAt: 5 * HOUR } as never;
		const moved = { id: "b1", updatedAt: 4 * HOUR } as never;
		vi.mocked(queries.getBooksForSync)
			.mockResolvedValueOnce([ahead])
			.mockResolvedValueOnce([moved]);
		vi.mocked(applySnapshot).mockClear();
		pullResponse.serverTime = SERVER;
		await pullSync();
		expect(vi.mocked(applySnapshot).mock.calls[0]?.[1]).toEqual([moved]);
		const shiftedAt = vi.mocked(queries.shiftBookStamps).mock.invocationCallOrder[0];
		expect(shiftedAt).toBeLessThan(vi.mocked(applySnapshot).mock.invocationCallOrder[0]);
	});

	it("moves nothing on the next pull", async () => {
		pullResponse.serverTime = SERVER;
		await pullSync();
		vi.mocked(queries.shiftBookStamps).mockClear();
		await pullSync();
		expect(queries.shiftBookStamps).not.toHaveBeenCalled();
	});

	it("moves nothing after a restart, where the offset is stored", async () => {
		pullResponse.serverTime = SERVER;
		await pullSync();
		_resetForTests();
		vi.mocked(queries.shiftBookStamps).mockClear();
		await pullSync();
		expect(queries.shiftBookStamps).not.toHaveBeenCalled();
	});

	it("moves nothing again after a pull that died while moving them", async () => {
		pullResponse.serverTime = SERVER;
		vi.mocked(queries.shiftSettingsStamp).mockRejectedValueOnce(new Error("disk full"));
		await expect(pullSync()).rejects.toThrow("disk full");
		_resetForTests();
		vi.mocked(queries.shiftBookStamps).mockClear();
		await pullSync();
		expect(queries.shiftBookStamps).not.toHaveBeenCalled();
	});

	it("moves nothing when the measurement cannot be stored first", async () => {
		pullResponse.serverTime = SERVER;
		vi.mocked(Preferences.set).mockRejectedValueOnce(new Error("no storage"));
		await pullSync();
		expect(queries.shiftBookStamps).not.toHaveBeenCalled();
	});

	it("is what a push from that clock runs first", async () => {
		pullResponse.serverTime = SERVER;
		await pushSync(new Set()).catch(() => {});
		const [path] = vi.mocked(authedFetch).mock.calls[0];
		expect(path).toMatch(/^\/api\/sync\?/);
		expect(queries.shiftBookStamps).toHaveBeenCalledWith(-HOUR);
	});
});

describe("a push before any pull has compared the clock", () => {
	const pushes = () =>
		vi.mocked(authedFetch).mock.calls.filter(([, init]) => init?.method === "POST");

	it("sends nothing when its pull gives no usable server time", async () => {
		await pushSync(new Set());
		expect(vi.mocked(authedFetch).mock.calls.length).toBeGreaterThan(0);
		expect(pushes()).toEqual([]);
	});

	it("sends after three tries, for a clock that cannot be measured", async () => {
		for (let i = 0; i < 3; i++) await pushSync(new Set());
		expect(pushes()).toEqual([]);
		const pulls = vi.mocked(authedFetch).mock.calls.length;
		// This mock has no highlight queries: reaching them means the push went on to build its payload.
		await expect(pushSync(new Set())).rejects.toThrow("getAllHighlights");
		expect(vi.mocked(authedFetch).mock.calls.length).toBe(pulls);
	});

	it("sends nothing from a full sync whose pull gave no usable server time", async () => {
		pullResponse.serverTime = SERVER;
		vi.mocked(authedFetch).mockImplementationOnce(async () => {
			vi.advanceTimersByTime(11_000);
			return Response.json({ ...pullResponse, serverTime: SERVER });
		});
		pullResponse.serverTime = undefined;
		await fullSync({ reportNotBackedUp: false });
		expect(pushes()).toEqual([]);
		expect(queries.shiftBookStamps).not.toHaveBeenCalled();
	});
});

describe("the first pull from a clock running behind", () => {
	it("moves nothing", async () => {
		vi.setSystemTime(SERVER - HOUR);
		pullResponse.serverTime = SERVER;
		await pullSync();
		expect(queries.shiftBookStamps).not.toHaveBeenCalled();
		expect(serverClockOffset()).toBe(HOUR);
	});
});
