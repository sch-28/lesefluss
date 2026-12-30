import type { SyncResponse } from "@lesefluss/core";
import { SERVER_SYNC_CAPABILITIES } from "@lesefluss/core";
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

vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));

vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => true),
}));

vi.mock("../../push", () => ({
	unregisterPush: vi.fn(async () => {}),
	clearDeliveredPushes: vi.fn(async () => {}),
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
		shiftBookStamps: vi.fn(async () => []),
		shiftSettingsStamp: vi.fn(async () => {}),
	},
}));

const NOW = Date.UTC(2026, 10, 21, 10);

let pullResponse: SyncResponse;
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async () => Response.json(pullResponse)),
}));

const {
	_resetUnmeasuredPushWaitsForTests,
	_setPullRetryDelaysForTests,
	fullSync,
	pullSync,
	pushSync,
	signOut,
} = await import("../index");
const { clearAccountScopedState } = await import("../session");
const { getSyncHealth } = await import("../sync-health");
const { authedFetch } = await import("../../authed-fetch");
const { Preferences } = await import("@capacitor/preferences");
const { _resetForTests } = await import("../server-clock");
const { registerPositionFlush } = await import("../../position-flush");

const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const pulls = () =>
	vi.mocked(authedFetch).mock.calls.filter(([path]) => String(path).startsWith("/api/sync?"));
const pushes = () =>
	vi.mocked(authedFetch).mock.calls.filter(([, init]) => init?.method === "POST");
// This mock has no highlight queries: reaching them means the push went on to build its payload.
const PUSH_WENT_ON = "getAllHighlights";

beforeEach(async () => {
	preferenceStore.clear();
	_resetForTests();
	_resetUnmeasuredPushWaitsForTests();
	_setPullRetryDelaysForTests([0, 0]);
	await clearAccountScopedState();
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	pullResponse = {
		books: [],
		settings: null,
		highlights: [],
		glossaryEntries: [],
		series: [],
		readingSessions: [],
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
		contentBookIds: [],
		serverTime: NOW,
	};
});

afterEach(() => {
	vi.useRealTimers();
	vi.mocked(authedFetch).mockReset();
	vi.mocked(authedFetch).mockImplementation(async () => Response.json(pullResponse));
	vi.mocked(Preferences.remove).mockClear();
});

describe("a failed first pull", () => {
	it("is retried, and the push goes on once one lands", async () => {
		vi.mocked(authedFetch).mockImplementationOnce(offline);
		await expect(pushSync(new Set())).rejects.toThrow(PUSH_WENT_ON);
		expect(pulls()).toHaveLength(2);
	});

	it("holds the push while every attempt fails", async () => {
		vi.mocked(authedFetch).mockImplementation(offline);
		await pushSync(new Set());
		expect(pulls()).toHaveLength(3);
		expect(pushes()).toEqual([]);
		expect(getSyncHealth(), "a held push is a failed sync (LESE-422)").toMatchObject({
			failures: 1,
			lastError: "Couldn't reach Lesefluss. Try again later.",
		});
	});

	it("is tried again by the next push", async () => {
		vi.mocked(authedFetch).mockImplementation(offline);
		await pushSync(new Set());
		vi.mocked(authedFetch).mockImplementation(async () => Response.json(pullResponse));
		await expect(pushSync(new Set())).rejects.toThrow(PUSH_WENT_ON);
		expect(pulls()).toHaveLength(4);
	});

	it("fails a full sync with the last attempt's error, pushing nothing", async () => {
		vi.mocked(authedFetch)
			.mockImplementationOnce(offline)
			.mockImplementationOnce(offline)
			.mockImplementationOnce(() => Promise.reject(new Error("still offline")));
		await expect(fullSync({ reportNotBackedUp: false })).rejects.toThrow("still offline");
		expect(pushes()).toEqual([]);
	});

	it("tries the held push again later, without a new change to send", async () => {
		_setPullRetryDelaysForTests([]);
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		vi.setSystemTime(NOW);
		vi.mocked(authedFetch).mockImplementation(offline);
		await pushSync(new Set());
		expect(pulls()).toHaveLength(1);

		vi.mocked(authedFetch).mockImplementation(async () => Response.json(pullResponse));
		await vi.advanceTimersByTimeAsync(30_000);
		expect(pulls(), "the retry pulled first, then went on to push").toHaveLength(2);
	});

	it("is shared by pushes that start together", async () => {
		vi.mocked(authedFetch).mockImplementation(offline);
		await Promise.all([pushSync(new Set()), pushSync(new Set())]);
		expect(pulls()).toHaveLength(3);
	});
});

describe("a push after a completed pull", () => {
	it("does not pull again", async () => {
		await pullSync();
		await expect(pushSync(new Set())).rejects.toThrow(PUSH_WENT_ON);
		expect(pulls()).toHaveLength(1);
	});

	it("pulls again for the next account", async () => {
		await pullSync();
		await clearAccountScopedState();
		await expect(pushSync(new Set())).rejects.toThrow(PUSH_WENT_ON);
		expect(pulls()).toHaveLength(2);
	});
});

describe("sign-out", () => {
	beforeEach(() => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(null, { status: 200 })),
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	it("saves the open reader's word and sends it before the token goes", async () => {
		preferenceStore.set("sync_token", "t1");
		const order: string[] = [];
		const off = registerPositionFlush(() => {
			order.push("flush");
		});
		vi.mocked(authedFetch).mockImplementation(async (path) => {
			order.push(String(path).startsWith("/api/sync?") ? "pull" : "other");
			return Response.json(pullResponse);
		});
		vi.mocked(Preferences.remove).mockImplementation(async ({ key }) => {
			if (key === "sync_token") order.push("token cleared");
			preferenceStore.delete(key);
		});
		await signOut();
		off();
		expect(order.slice(0, 3)).toEqual(["flush", "pull", "token cleared"]);
	});

	it("is not held up by a flush that never settles", async () => {
		vi.useRealTimers();
		const off = registerPositionFlush(() => new Promise(() => {}));
		const startedAt = Date.now();
		await signOut();
		off();
		expect(Date.now() - startedAt).toBeLessThan(4000);
	});
});

describe("the pull's picture list (LESE-412.3)", () => {
	it("names this device's covers and keeps only what the answer says the server holds", async () => {
		const { queries } = await import("../../db/queries");
		vi.mocked(queries.getBooksForSync).mockResolvedValueOnce([
			{ id: "b1", customCoverUpdatedAt: 5, deleted: false },
		] as never);
		preferenceStore.set("sync_server_pictures", JSON.stringify({ "b:b1": "5" }));
		preferenceStore.set("sync_server_sends_picture_delta", "1");
		await pullSync();
		const [, init] = pulls()[0] ?? [];
		expect(new Headers(init?.headers).get("X-Sync-Have-Pictures")).toContain("b:b1@5");
		expect(JSON.parse(preferenceStore.get("sync_server_pictures") ?? "null")).toEqual({});
	});
});

/** v3.0.5's CORS preflight answer and pull capabilities, as that tag ships them. */
const V3_0_5_ALLOWED_HEADERS = [
	"content-type",
	"authorization",
	"x-sync-have",
	"x-sync-have-revs",
	"x-sync-capabilities",
];
const V3_0_5_SERVER_CAPABILITIES = [
	"book-revisions",
	"book-format:v1",
	"page-books:v1",
	"collection-entries:v1",
	"connectors:v1",
	"folder-watch:v1",
	"page-comments:v1",
	"storage-copies",
	"connector-sharing",
];

describe("a pull against a 3.0 server (LESE-422)", () => {
	const sentHeaders = (n: number) =>
		[...new Headers(pulls()[n]?.[1]?.headers).keys()].map((h) => h.toLowerCase());

	beforeEach(async () => {
		const { queries } = await import("../../db/queries");
		vi.mocked(queries.getBooksForSync).mockResolvedValue([
			{ id: "b1", customCoverUpdatedAt: 5, deleted: false },
		] as never);
	});
	afterEach(async () => {
		const { queries } = await import("../../db/queries");
		vi.mocked(queries.getBooksForSync).mockResolvedValue([]);
	});

	it("sends only headers its CORS allow-list takes, before any pull said more", async () => {
		pullResponse.serverCapabilities = V3_0_5_SERVER_CAPABILITIES;
		await pullSync();
		await pullSync();
		for (const n of [0, 1]) {
			expect(sentHeaders(n).filter((h) => !V3_0_5_ALLOWED_HEADERS.includes(h))).toEqual([]);
		}
	});

	it("names this device's pictures once a pull found a server that takes them", async () => {
		await pullSync();
		expect(sentHeaders(0)).not.toContain("x-sync-have-pictures");
		await pullSync();
		expect(new Headers(pulls()[1]?.[1]?.headers).get("X-Sync-Have-Pictures")).toContain("b:b1@5");
	});

	it("gets through again when a server it named them to is rolled back to 3.0", async () => {
		preferenceStore.set("sync_server_sends_picture_delta", "1");
		pullResponse.serverCapabilities = V3_0_5_SERVER_CAPABILITIES;
		// The preflight refuses an unknown header, which fetch reports as a TypeError.
		vi.mocked(authedFetch).mockImplementation(async (_path, init) => {
			const refused = [...new Headers(init?.headers).keys()].some(
				(h) => !V3_0_5_ALLOWED_HEADERS.includes(h.toLowerCase()),
			);
			if (refused) throw new TypeError("Failed to fetch");
			return Response.json(pullResponse);
		});
		await expect(pullSync()).rejects.toThrow("Failed to fetch");
		await pullSync();
		expect(sentHeaders(0)).toContain("x-sync-have-pictures");
		expect(sentHeaders(1)).not.toContain("x-sync-have-pictures");
	});

	it("stops naming them when the server turns out older again", async () => {
		preferenceStore.set("sync_server_sends_picture_delta", "1");
		pullResponse.serverCapabilities = V3_0_5_SERVER_CAPABILITIES;
		await pullSync();
		await pullSync();
		expect(sentHeaders(1)).not.toContain("x-sync-have-pictures");
	});
});
