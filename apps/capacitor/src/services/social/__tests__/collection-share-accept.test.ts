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
	writeSharedCollectionCopy: mocks.write,
}));
vi.mock("../../db/queries/collections", () => ({ deleteCollection: mocks.deleteCollection }));
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));

const { AuthedFetchError } = mocks;
const { acceptCollectionShare, applyCollectionShareUpdate, listCollectionShares } = await import(
	"../collection-shares"
);

type Answer = () => Promise<unknown>;
/** The server's list on GET; `respond` answers the POST. */
async function server(respond: Answer) {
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
	]) {
		mock.mockClear();
	}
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
