// @vitest-environment node
//
// Collections through the sync route, against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	normalizeSeriesKey,
	type SyncCollection,
	type SyncCollectionBook,
	type SyncCollectionEntry,
	type SyncPayload,
	type SyncResponse,
	seriesCollectionId,
} from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncCollectionBooks, syncCollectionEntries, syncCollections } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
// The handlers are called directly with a user; auth would need OAuth env to even load.
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("sync route collections (integration)", () => {
	const userId = `test-collections-${randomUUID().slice(0, 8)}`;

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Shelves", email: `${userId}@example.test` });
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(syncCollections).where(eq(syncCollections.userId, userId));
		await db.delete(syncCollectionBooks).where(eq(syncCollectionBooks.userId, userId));
		await db.delete(syncCollectionEntries).where(eq(syncCollectionEntries.userId, userId));
		await db.delete(user).where(eq(user.id, userId));
	});

	function push(extra: Partial<SyncPayload>) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...extra,
		};
		return syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: userId } },
		});
	}

	async function pull(): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync"),
			context: { user: { id: userId } },
		});
		return (await res.json()) as SyncResponse;
	}

	const shelf: SyncCollection = {
		collectionId: "c1",
		name: "Shelf",
		sortOrder: 1,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
	};
	const member = (bookId: string, updatedAt: number): SyncCollectionBook => ({
		collectionId: "c1",
		bookId,
		deleted: false,
		updatedAt,
	});

	test("two devices each adding a book keep both, and the pull returns them", async () => {
		expect(
			(await push({ collections: [shelf], collectionBooks: [member("aaaaaaaa", 2_000)] })).ok,
		).toBe(true);
		expect(
			(await push({ collections: [shelf], collectionBooks: [member("bbbbbbbb", 2_100)] })).ok,
		).toBe(true);
		const data = await pull();
		expect(data.collections).toEqual([
			{
				...shelf,
				ordered: false,
				seriesKey: null,
				view: null,
				display: null,
				description: null,
				coverBookId: null,
				coverImage: null,
				sourceConnectorId: null,
				sourcePath: null,
				watched: false,
			},
		]);
		expect(data.collectionBooks?.map((m) => m.bookId).sort()).toEqual(["aaaaaaaa", "bbbbbbbb"]);
	});

	test("a push from an app without collections succeeds and changes nothing", async () => {
		const res = await push({});
		expect(res.ok).toBe(true);
		const data = await pull();
		expect(data.collections).toHaveLength(1);
		expect(data.collectionBooks).toHaveLength(2);
	});

	test("a series collection round-trips its key, derived id, order and indexes", async () => {
		const seriesKey = normalizeSeriesKey("The Expanse") as string;
		const series: SyncCollection = {
			collectionId: seriesCollectionId(seriesKey),
			name: "The Expanse",
			sortOrder: 2,
			ordered: true,
			seriesKey,
			deleted: false,
			createdAt: 3_000,
			updatedAt: 3_000,
		};
		const volume = (bookId: string, seriesIndex: number, position: number) => ({
			collectionId: series.collectionId,
			bookId,
			seriesIndex,
			position,
			deleted: false,
			updatedAt: 3_000,
		});
		const volumes = [volume("cccccccc", 1, 1), volume("dddddddd", 2.5, 2)];
		expect((await push({ collections: [series], collectionBooks: volumes })).ok).toBe(true);

		const data = await pull();
		expect(data.collections?.find((c) => c.collectionId === series.collectionId)).toEqual({
			...series,
			view: null,
			display: null,
			description: null,
			coverBookId: null,
			coverImage: null,
			sourceConnectorId: null,
			sourcePath: null,
			watched: false,
		});
		const pulled = data.collectionBooks?.filter((m) => m.collectionId === series.collectionId);
		expect(pulled?.sort((a, b) => a.bookId.localeCompare(b.bookId))).toEqual(volumes);
	});

	const entry = (overrides: Partial<SyncCollectionEntry> = {}): SyncCollectionEntry => ({
		entryId: "e000000000000001",
		collectionId: "c1",
		title: "Hyperion",
		author: "Dan Simmons",
		bookSeriesName: "Hyperion Cantos",
		bookSeriesNumber: 1,
		bookSeriesVolume: "1989",
		seriesIndex: 4,
		position: 0.5,
		sourceSha256: "a".repeat(64),
		linkedBookId: null,
		deleted: false,
		createdAt: 4_000,
		updatedAt: 4_000,
		...overrides,
	});

	test("a missing entry round-trips every field, and an older copy does not overwrite it", async () => {
		expect((await push({ collectionEntries: [entry()] })).ok).toBe(true);
		expect((await pull()).collectionEntries).toEqual([entry()]);

		expect(
			(await push({ collectionEntries: [entry({ title: "Stale", updatedAt: 3_000 })] })).ok,
		).toBe(true);
		expect((await push({})).ok).toBe(true);
		expect((await pull()).collectionEntries).toEqual([entry()]);
	});

	test("the link-up tombstone wins and names the book", async () => {
		const linked = entry({ deleted: true, linkedBookId: "eeeeeeee", updatedAt: 5_000 });
		expect((await push({ collectionEntries: [linked] })).ok).toBe(true);
		expect((await pull()).collectionEntries).toEqual([linked]);
	});

	test("a malformed entry is refused", async () => {
		const res = await push({
			collectionEntries: [entry({ entryId: "e000000000000002", title: "", updatedAt: 6_000 })],
		});
		expect(res.status).toBe(400);
	});

	test("a watched folder round-trips without any address, and an older app keeps it (LESE-270.6)", async () => {
		const folder = { sourceConnectorId: "c0ffee01", sourcePath: "comics/part-7/", watched: true };
		const watched: SyncCollection = { ...shelf, collectionId: "w1", ...folder };
		expect((await push({ collections: [watched] })).ok).toBe(true);
		expect((await pull()).collections?.find((c) => c.collectionId === "w1")).toMatchObject(folder);
		const older: SyncCollection = {
			...shelf,
			collectionId: "w1",
			name: "Renamed",
			updatedAt: 2_000,
		};
		expect((await push({ collections: [older] })).ok).toBe(true);
		const pulled = (await pull()).collections?.find((c) => c.collectionId === "w1");
		expect(pulled).toMatchObject({ ...folder, name: "Renamed" });
		expect(JSON.stringify(pulled)).not.toContain("://");
		const address = { ...watched, sourcePath: "https://k:s@s3.example.com/b/", updatedAt: 3_000 };
		expect((await push({ collections: [address] })).ok).toBe(false);
		expect((await pull()).collections?.find((c) => c.collectionId === "w1")).toMatchObject(folder);
		await push({ collections: [{ ...watched, deleted: true, updatedAt: 4_000 }] });
	});
});
