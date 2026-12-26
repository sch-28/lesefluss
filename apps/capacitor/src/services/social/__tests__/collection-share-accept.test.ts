// @vitest-environment node
import { collectionShareMatcher } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SHA = "a".repeat(64);
const KEY = "5c".repeat(32);

const mocks = vi.hoisted(() => ({
	authedFetch: vi.fn(),
	write: vi.fn(async (_id: string, _name: string, _places: unknown) => {}),
	hashes: vi.fn(),
	deleteCollection: vi.fn(async () => {}),
	deletedIds: vi.fn(async (_ids: readonly string[]): Promise<string[]> => []),
	liveIds: vi.fn(async (_ids: readonly string[]): Promise<string[]> => []),
	gaps: vi.fn(),
	applyEntryLinks: vi.fn(async (_links: unknown) => {}),
	token: vi.fn(async (): Promise<string | null> => "token"),
	prefs: new Map<string, string>(),
	AuthedFetchError: class extends Error {
		constructor(
			readonly status: number,
			readonly text: string,
			readonly body: unknown,
		) {
			super("refused");
		}
	},
}));
vi.mock("../../authed-fetch", () => ({
	authedFetch: mocks.authedFetch,
	AuthedFetchError: mocks.AuthedFetchError,
}));
vi.mock("../../db/queries/shared-collection-copy", () => ({
	getBookFileHashes: mocks.hashes,
	getDeletedCollectionIds: mocks.deletedIds,
	getLiveCollectionIds: mocks.liveIds,
	getSharedCopyGaps: mocks.gaps,
	writeSharedCollectionCopy: mocks.write,
}));
vi.mock("../../db/queries/collections", () => ({ deleteCollection: mocks.deleteCollection }));
vi.mock("../../db/queries/collection-entries", () => ({ applyEntryLinks: mocks.applyEntryLinks }));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../sync/session", () => ({ getToken: mocks.token, IS_WEB_BUILD: false }));
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: mocks.prefs.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			mocks.prefs.set(key, value);
		},
	},
}));

const { AuthedFetchError } = mocks;
const {
	_resetLinkReadsForTests,
	acceptCollectionShare,
	applyCollectionShareUpdate,
	linkSharedCopies,
	listCollectionShares,
	scheduleSharedCopyLinks,
	sharedCopyOwners,
} = await import("../collection-shares");

type Answer = () => Promise<unknown>;
/** The server's list on GET; `respond` answers the POST. */
async function server(respond: Answer, extra: { formerCopyIds?: string[] } = {}) {
	const digest = await collectionShareMatcher(KEY);
	const snapshot = {
		shareId: "s1",
		name: "City Watch",
		version: 3,
		key: KEY,
		entries: [
			{ title: "Guards! Guards!", number: 1, matchKey: await digest(SHA) },
			{ title: "Men at Arms", number: 2, matchKey: null },
		],
		...extra,
	};
	mocks.authedFetch.mockImplementation(async (_path: string, init?: { method?: string }) =>
		init?.method === "POST" ? { json: respond } : { json: async () => snapshot },
	);
}
const posted = () =>
	mocks.authedFetch.mock.calls
		.filter(([, init]) => init?.method === "POST")
		.map(([, init]) => JSON.parse(init.body));
const places = [
	{ title: "Guards! Guards!", number: 1, bookId: "mine" },
	{ title: "Men at Arms", number: 2, bookId: null },
];

beforeEach(() => {
	for (const mock of [
		mocks.authedFetch,
		mocks.write,
		mocks.hashes,
		mocks.deleteCollection,
		mocks.deletedIds,
		mocks.liveIds,
		mocks.gaps,
		mocks.applyEntryLinks,
	]) {
		mock.mockClear();
	}
	mocks.prefs.clear();
	_resetLinkReadsForTests();
	mocks.hashes.mockResolvedValue([{ id: "mine", sourceSha256: SHA }]);
});

describe("accepting a shared list", () => {
	it("writes the copy, then tells the server its id and the version it holds", async () => {
		await server(async () => ({ ok: true }));
		const copyId = await acceptCollectionShare("s1");
		expect(mocks.write).toHaveBeenCalledWith(copyId, "City Watch", places);
		expect(posted()).toEqual([
			{ shareId: "s1", action: "accept", version: 3, copyCollectionId: copyId },
		]);
		expect(mocks.write.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.authedFetch.mock.invocationCallOrder[1] as number,
		);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("takes the copy back when the server refuses", async () => {
		const refusal = new AuthedFetchError(409, "", { error: "unavailable" });
		await server(async () => {
			throw refusal;
		});
		await expect(acceptCollectionShare("s1")).rejects.toBe(refusal);
		expect(mocks.deleteCollection).toHaveBeenCalledWith(mocks.write.mock.calls[0]?.[0]);
	});

	it("keeps the copy when the answer is lost, and a retry writes into the same one", async () => {
		await server(async () => {
			throw new TypeError("Failed to fetch");
		});
		await expect(acceptCollectionShare("s2")).rejects.toBeInstanceOf(TypeError);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
		const kept = mocks.write.mock.calls[0]?.[0];

		await server(async () => ({ ok: true }));
		expect(await acceptCollectionShare("s2")).toBe(kept);
	});

	it("keeps the copy's id across a restart, so the retry accepts that copy", async () => {
		await server(async () => {
			throw new TypeError("Failed to fetch");
		});
		await expect(acceptCollectionShare("s5")).rejects.toBeInstanceOf(TypeError);
		const kept = mocks.write.mock.calls[0]?.[0];

		vi.resetModules();
		const restarted = await import("../collection-shares");
		await server(async () => ({ ok: true }));
		expect(await restarted.acceptCollectionShare("s5")).toBe(kept);
		expect(posted().at(-1)).toMatchObject({ action: "accept", copyCollectionId: kept });
		expect(new Set(mocks.write.mock.calls.map(([id]) => id))).toEqual(new Set([kept]));
	});

	it("writes a list shared again after a stop into the reader's copy from before", async () => {
		await server(async () => ({ ok: true }), { formerCopyIds: ["older", "before", "gone"] });
		mocks.liveIds.mockResolvedValueOnce(["older", "before"]);
		expect(await acceptCollectionShare("s6")).toBe("before");
		expect(mocks.liveIds).toHaveBeenCalledWith(["older", "before", "gone"]);
		expect(mocks.write).toHaveBeenCalledWith("before", "City Watch", places);
	});

	it("starts a new copy when no copy from before is left, and never deletes one on a refusal", async () => {
		await server(async () => ({ ok: true }), { formerCopyIds: ["gone"] });
		const copyId = await acceptCollectionShare("s7");
		expect(copyId).not.toBe("gone");

		await server(
			async () => {
				throw new AuthedFetchError(409, "", { error: "unavailable" });
			},
			{ formerCopyIds: ["before"] },
		);
		mocks.liveIds.mockResolvedValueOnce(["before"]);
		await expect(acceptCollectionShare("s8")).rejects.toBeInstanceOf(AuthedFetchError);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("starts a new copy when the kept one was deleted before the retry", async () => {
		await server(async () => {
			throw new TypeError("Failed to fetch");
		});
		await expect(acceptCollectionShare("s4")).rejects.toBeInstanceOf(TypeError);
		const kept = mocks.write.mock.calls[0]?.[0];

		await server(async () => ({ ok: true }));
		mocks.write.mockRejectedValueOnce(new Error("SHARED_COPY_GONE"));
		const copyId = await acceptCollectionShare("s4");
		expect(copyId).not.toBe(kept);
		expect(posted().at(-1)).toMatchObject({ action: "accept", copyCollectionId: copyId });
	});

	it("keeps the copy on a server error, which may come after the accept was stored", async () => {
		await server(async () => {
			throw new AuthedFetchError(502, "", null);
		});
		await expect(acceptCollectionShare("s3")).rejects.toBeInstanceOf(AuthedFetchError);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});
});

describe("applying an update", () => {
	it("rewrites the same copy and reports the version it now holds", async () => {
		await server(async () => ({ ok: true }));
		await applyCollectionShareUpdate("s1", "copy1");
		expect(mocks.write).toHaveBeenCalledWith("copy1", "City Watch", places);
		expect(posted()).toEqual([{ shareId: "s1", action: "apply", version: 3 }]);
	});
});

describe("listing shares", () => {
	const lostAccept = async (shareId: string) => {
		await server(async () => {
			throw new TypeError("Failed to fetch");
		});
		await expect(acceptCollectionShare(shareId)).rejects.toBeInstanceOf(TypeError);
		return mocks.write.mock.calls.at(-1)?.[0] as string;
	};
	const listing = (received: unknown[], read: () => unknown, removedBeforeAccept?: string[]) =>
		mocks.authedFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
			if (init?.method === "POST") return { json: async () => ({ ok: true }) };
			if (path.includes("?id=")) return { json: async () => read() };
			return { json: async () => ({ sent: [], received, removedBeforeAccept }) };
		});

	const reads = () =>
		mocks.authedFetch.mock.calls.filter(([path]) => String(path).includes("?id=")).length;

	it("removes a copy whose accept did land once the share is taken down", async () => {
		const copyId = await lostAccept("t1");
		listing([{ shareId: "t1", state: "removed", copyCollectionId: copyId }], () => ({}));
		await listCollectionShares();
		expect(mocks.deleteCollection).toHaveBeenCalledWith(copyId);
	});

	it("removes a copy whose accept never landed once the share is taken down, and a retry writes none", async () => {
		const copyId = await lostAccept("t6");
		const refused = () => {
			throw new AuthedFetchError(409, "", { error: "unavailable" });
		};
		listing([], refused, ["t6"]);
		const before = reads();
		await listCollectionShares();
		expect(mocks.deleteCollection).toHaveBeenCalledWith(copyId);
		expect(reads()).toBe(before);
		const writes = mocks.write.mock.calls.length;
		await expect(acceptCollectionShare("t6")).rejects.toBeInstanceOf(AuthedFetchError);
		expect(mocks.write.mock.calls.length).toBe(writes);
		mocks.deleteCollection.mockClear();
		await listCollectionShares();
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("keeps a copy as the reader's own list once the share is withdrawn before the accept landed", async () => {
		await lostAccept("t3");
		listing([], () => {
			throw new AuthedFetchError(409, "", { error: "unavailable" });
		});
		await listCollectionShares();
		const before = reads();
		await listCollectionShares();
		expect(reads()).toBe(before);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("keeps the copy and asks again after a rate limit or a sign-out", async () => {
		await lostAccept("t4");
		listing([], () => {
			throw new AuthedFetchError(429, "", { error: "rate_limited" });
		});
		await listCollectionShares();
		listing([], () => {
			throw new Error("Not authenticated");
		});
		await listCollectionShares();
		const before = reads();
		await listCollectionShares();
		expect(reads()).toBe(before + 1);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("never holds a copy from before a stop as unconfirmed, so a takedown cannot remove it", async () => {
		await server(
			async () => {
				throw new TypeError("Failed to fetch");
			},
			{ formerCopyIds: ["before"] },
		);
		mocks.liveIds.mockResolvedValueOnce(["before"]);
		await expect(acceptCollectionShare("t5")).rejects.toBeInstanceOf(TypeError);
		listing([], () => {
			throw new AuthedFetchError(409, "", { error: "unavailable" });
		});
		await listCollectionShares();
		expect(reads()).toBe(1);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("forgets the copy once the server lists its accept, and keeps it while offline", async () => {
		const copyId = await lostAccept("t2");
		listing([], () => {
			throw new TypeError("Failed to fetch");
		});
		await listCollectionShares();
		listing([{ shareId: "t2", state: "accepted", copyCollectionId: copyId }], () => {
			throw new AuthedFetchError(409, "", { error: "unavailable" });
		});
		await listCollectionShares();
		const before = reads();
		await listCollectionShares();
		expect(reads()).toBe(before);
		expect(mocks.deleteCollection).not.toHaveBeenCalled();
	});

	it("leaves the share of a copy the reader deleted and drops it from the list", async () => {
		const received = [
			{ shareId: "kept", state: "accepted", copyCollectionId: "c1" },
			{ shareId: "gone", state: "accepted", copyCollectionId: "c2" },
			{ shareId: "down", state: "removed", copyCollectionId: "c3" },
		];
		mocks.authedFetch.mockImplementation(async (_path: string, init?: { method?: string }) => ({
			json: async () => (init?.method === "POST" ? { ok: true } : { sent: [], received }),
		}));
		mocks.deletedIds.mockResolvedValueOnce(["c2"]);

		const shares = await listCollectionShares();
		expect(mocks.deletedIds).toHaveBeenCalledWith(["c1", "c2"]);
		expect(posted()).toEqual([{ shareId: "gone", action: "leave" }]);
		expect(shares.received.map((r) => r.shareId)).toEqual(["kept", "down"]);
	});
});

describe("linking a shared copy's missing places", () => {
	const copy = "copy-1";
	async function serve(state = "accepted") {
		const digest = await collectionShareMatcher(KEY);
		const snapshot = {
			shareId: "s1",
			name: "City Watch",
			version: 3,
			key: KEY,
			entries: [
				{ title: "Guards! Guards!", number: 1, matchKey: null },
				{ title: "Men at Arms", number: 2, matchKey: await digest(SHA) },
			],
		};
		const list = {
			sent: [],
			received: [{ shareId: "s1", state, copyCollectionId: copy, sender: { id: "u2" } }],
		};
		mocks.authedFetch.mockImplementation(async (path: string) => ({
			json: async () => (path.includes("?id=") ? snapshot : list),
		}));
	}
	const gap = (id: string, title: string, position: number) => ({
		id,
		title,
		seriesIndex: position + 1,
		position,
	});

	it("links the entry at the list's place to a book imported since, as a member of the copy", async () => {
		await serve();
		mocks.gaps.mockResolvedValue({
			entries: [gap("e1", "Guards! Guards!", 0), gap("e2", "Men at Arms", 1)],
			memberIds: [],
		});
		expect(await linkSharedCopies()).toBe(1);
		expect(mocks.applyEntryLinks).toHaveBeenCalledWith([
			{
				entryId: "e2",
				collectionId: copy,
				bookId: "mine",
				join: true,
				seriesIndex: 2,
				position: 1,
			},
		]);
	});

	it("links nothing where the copy's entry there is another title, or the book is in the copy already", async () => {
		await serve();
		mocks.gaps.mockResolvedValue({ entries: [gap("e2", "Feet of Clay", 1)], memberIds: [] });
		expect(await linkSharedCopies()).toBe(0);
		_resetLinkReadsForTests();
		mocks.gaps.mockResolvedValue({ entries: [gap("e2", "Men at Arms", 1)], memberIds: ["mine"] });
		expect(await linkSharedCopies()).toBe(0);
		expect(mocks.applyEntryLinks).not.toHaveBeenCalled();
	});

	it("reads a list with gaps again only once the library's hashes change or a while has passed (LESE-420)", async () => {
		const reads = () =>
			mocks.authedFetch.mock.calls.filter(([path]) => String(path).includes("?id=")).length;
		await serve();
		mocks.gaps.mockResolvedValue({ entries: [gap("e2", "Feet of Clay", 1)], memberIds: [] });
		const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			for (let i = 0; i < 4; i++) await linkSharedCopies();
			expect(reads()).toBe(1);
			mocks.hashes.mockResolvedValue([
				{ id: "mine", sourceSha256: SHA },
				{ id: "new", sourceSha256: "b".repeat(64) },
			]);
			await linkSharedCopies();
			await linkSharedCopies();
			expect(reads()).toBe(2);
			now.mockReturnValue(1_000_000 + 31 * 60_000);
			await linkSharedCopies();
			expect(reads()).toBe(3);
		} finally {
			now.mockRestore();
		}
	});

	it("asks the server nothing while signed out", async () => {
		await serve();
		mocks.token.mockResolvedValueOnce(null);
		expect(await linkSharedCopies()).toBe(0);
		expect(mocks.authedFetch).not.toHaveBeenCalled();
	});

	it("runs once after a batch of imports", async () => {
		vi.useFakeTimers();
		try {
			await serve();
			mocks.gaps.mockResolvedValue({ entries: [], memberIds: [] });
			for (let i = 0; i < 5; i++) scheduleSharedCopyLinks(1000);
			await vi.advanceTimersByTimeAsync(1000);
			expect(mocks.authedFetch).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves a share not accepted, or a copy with no missing place, unread", async () => {
		await serve("pending");
		expect(await linkSharedCopies()).toBe(0);
		await serve();
		mocks.gaps.mockResolvedValue({ entries: [], memberIds: [] });
		expect(await linkSharedCopies()).toBe(0);
		expect(mocks.authedFetch.mock.calls.filter(([path]) => String(path).includes("?id="))).toEqual(
			[],
		);
	});
});

describe("whose list a copy is", () => {
	it("names the sender of each copy the reader holds, and no copy that is gone", () => {
		const received = (copyCollectionId: string, state: string, name: string | null) => ({
			copyCollectionId,
			state,
			sender: name ? { userId: name, name, handle: name, avatarUrl: null } : null,
		});
		const owners = sharedCopyOwners({
			sent: [],
			received: [
				received("c1", "accepted", "Anna"),
				received("c2", "accepted", null),
				received("c3", "removed", "Ben"),
			],
		} as never);
		expect([...owners]).toEqual([
			["c1", "from Anna"],
			["c2", "from a friend"],
		]);
	});
});
