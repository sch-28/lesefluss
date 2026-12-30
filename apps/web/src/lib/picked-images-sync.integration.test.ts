// @vitest-environment node
//
// LESE-332 / LESE-16: a picked book cover and a glossary picture through the real
// sync route against Postgres. Skipped when DATABASE_URL is unset;
// `bash scripts/integration-pg.sh` provides one.
import { randomUUID } from "node:crypto";
import {
	bookPictureKey,
	formatHavePictures,
	glossaryPictureKey,
	pictureFingerprint,
	SYNC_HAVE_PICTURES_HEADER,
	type SyncBook,
	type SyncGlossaryEntry,
	type SyncPayload,
	type SyncResponse,
} from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBooks, syncGlossaryEntries } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1,pictures:v1" };
/** What the released 3.0.5 app sends on every pull: no pictures capability, no picture header. */
const APP_3_0_5 = {
	"X-Sync-Capabilities":
		"tokenizer:v2,book-revisions,book-format:v1,page-books:v1,collection-entries:v1,connectors:v1,folder-watch:v1,page-comments:v1,storage-copies",
};
const ID = "ab332160";
const PNG_A = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
const PNG_B = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAC";

describe.skipIf(!hasDb)("picked images through sync (integration)", () => {
	const userId = `test-images-${randomUUID().slice(0, 8)}`;

	const wipe = async () => {
		await db.delete(syncGlossaryEntries).where(eq(syncGlossaryEntries.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
	};

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Images", email: `${userId}@example.test` });
	});
	beforeEach(wipe);
	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(eq(user.id, userId));
	});

	async function push(
		books: unknown[],
		glossaryEntries: unknown[] = [],
		client: Record<string, string> = APP,
	) {
		const payload = {
			books,
			settings: null,
			highlights: [],
			glossaryEntries,
			series: [],
			readingSessions: [],
		} as unknown as SyncPayload;
		return syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...client },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: userId } },
		});
	}

	async function pull(
		pictures?: Map<string, string>,
		client: Record<string, string> = APP,
	): Promise<SyncResponse> {
		const headers: Record<string, string> = { ...client };
		if (pictures) headers[SYNC_HAVE_PICTURES_HEADER] = formatHavePictures(pictures);
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	const book = (overrides: Partial<SyncBook> = {}): SyncBook => ({
		bookId: ID,
		title: "Book",
		author: null,
		fileSize: 0,
		wordCount: 3,
		wordPosition: 0,
		content: "one two three",
		coverImage: null,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1_000,
		metadataUpdatedAt: 1_000,
		...overrides,
	});

	const entry = (overrides: Partial<SyncGlossaryEntry> = {}): SyncGlossaryEntry => ({
		entryId: "gloss-1",
		bookId: null,
		label: "Ash",
		notes: null,
		color: "#888888",
		hideMarker: false,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
		...overrides,
	});

	describe("book cover", () => {
		test("a picked cover reaches another device; a book never given one sends no field", async () => {
			await push([book()]);
			expect((await pull()).books[0]).not.toHaveProperty("customCover");
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			expect((await pull()).books[0]).toMatchObject({
				customCover: PNG_A,
				customCoverUpdatedAt: 2_000,
			});
		});

		test("the later pick wins, an older one and a client without the field keep it", async () => {
			await push([book({ customCover: PNG_B, customCoverUpdatedAt: 3_000 })]);
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			await push([book({ updatedAt: 5_000 })]);
			expect((await pull()).books[0]).toMatchObject({
				customCover: PNG_B,
				customCoverUpdatedAt: 3_000,
			});
		});

		test("a reset travels as a newer null", async () => {
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			await push([book({ customCover: null, customCoverUpdatedAt: 3_000 })]);
			expect((await pull()).books[0]).toMatchObject({
				customCover: null,
				customCoverUpdatedAt: 3_000,
			});
		});

		test("a tombstone drops the picture", async () => {
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			await push([book({ deleted: true, updatedAt: 2_000 })]);
			const [row] = await db.select().from(syncBooks).where(eq(syncBooks.userId, userId));
			expect(row?.customCover).toBeNull();
		});

		test("refuses something that is not an image", async () => {
			const svg = `data:image/svg+xml;base64,${btoa("<svg/>")}`;
			const res = await push([book({ customCover: svg, customCoverUpdatedAt: 2_000 })]);
			expect(res.status).toBe(400);
		});
	});

	describe("glossary picture", () => {
		test("a picture reaches another device and a client without the field keeps it", async () => {
			await push([], [entry({ image: PNG_A })]);
			expect((await pull()).glossaryEntries[0]?.image).toBe(PNG_A);
			await push([], [entry({ notes: "edited", updatedAt: 2_000 })]);
			const pulled = (await pull()).glossaryEntries[0];
			expect(pulled).toMatchObject({ notes: "edited", image: PNG_A });
		});

		test("a newer null removes it, a delete clears it", async () => {
			await push([], [entry({ image: PNG_A })]);
			await push([], [entry({ image: null, updatedAt: 2_000 })]);
			expect((await pull()).glossaryEntries[0]?.image).toBeNull();
			await push([], [entry({ image: PNG_B, updatedAt: 3_000 })]);
			await push([], [entry({ deleted: true, updatedAt: 4_000 })]);
			const [row] = await db
				.select()
				.from(syncGlossaryEntries)
				.where(eq(syncGlossaryEntries.userId, userId));
			expect(row?.image).toBeNull();
		});

		test("refuses a picture past the cap", async () => {
			const big = `${PNG_A}${"A".repeat(20_000)}`;
			expect((await push([], [entry({ image: big })])).status).toBe(400);
		});
	});

	describe("only changed pictures travel (LESE-412.3)", () => {
		test("a pull leaves out the cover a device already holds at that revision", async () => {
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			const held = await pull(new Map([[bookPictureKey(ID), "2000"]]));
			expect(held.books[0]).not.toHaveProperty("customCover");
			expect(held.books[0]).not.toHaveProperty("customCoverUpdatedAt");
			const stale = await pull(new Map([[bookPictureKey(ID), "1000"]]));
			expect(stale.books[0]).toMatchObject({ customCover: PNG_A, customCoverUpdatedAt: 2_000 });
		});

		test("a pull tells a device that lists a cover the server lacks that it holds none", async () => {
			await push([book()]);
			const pulled = await pull(new Map([[bookPictureKey(ID), "2000"]]));
			expect(pulled.books[0]?.customCoverUpdatedAt).toBeNull();
			const unlisted = await pull(new Map());
			expect(unlisted.books[0]).not.toHaveProperty("customCoverUpdatedAt");
		});

		test("a pull leaves out a glossary picture the device holds, and sends a changed one", async () => {
			await push([], [entry({ image: PNG_A })]);
			const held = await pull(
				new Map([[glossaryPictureKey("gloss-1"), pictureFingerprint(PNG_A)]]),
			);
			expect(held.glossaryEntries[0]).not.toHaveProperty("image");
			const stale = await pull(
				new Map([[glossaryPictureKey("gloss-1"), pictureFingerprint(PNG_B)]]),
			);
			expect(stale.glossaryEntries[0]?.image).toBe(PNG_A);
		});

		test("a removed glossary picture still reaches a device that holds one", async () => {
			await push([], [entry({ image: PNG_A })]);
			await push([], [entry({ image: null, updatedAt: 2_000 })]);
			const pulled = await pull(
				new Map([[glossaryPictureKey("gloss-1"), pictureFingerprint(PNG_A)]]),
			);
			expect(pulled.glossaryEntries[0]?.image).toBeNull();
		});

		test("a pushed cover without the picture keeps the stored one", async () => {
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			await push([book({ updatedAt: 3_000 })]);
			const [row] = await db.select().from(syncBooks).where(eq(syncBooks.userId, userId));
			expect(row?.customCover).toBe(PNG_A);
		});
	});

	describe("a 3.0.5 client replayed against this pull (LESE-421.1)", () => {
		test("gets no picture fields, and everything else it reads", async () => {
			await push(
				[book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })],
				[entry({ image: PNG_A })],
			);
			const answer = await pull(undefined, APP_3_0_5);
			for (const key of [
				"books",
				"settings",
				"highlights",
				"glossaryEntries",
				"series",
				"readingSessions",
			]) {
				expect(answer).toHaveProperty(key);
			}
			// 3.0.5 refuses to sync with a server that does not keep revisions apart.
			expect(answer.serverCapabilities).toContain("book-revisions");
			expect(answer.books[0]).toMatchObject({ bookId: ID, title: "Book", wordCount: 3 });
			expect(answer.books[0]).not.toHaveProperty("customCover");
			expect(answer.books[0]).not.toHaveProperty("customCoverUpdatedAt");
			expect(answer.glossaryEntries[0]).toMatchObject({ entryId: "gloss-1", label: "Ash" });
			expect(answer.glossaryEntries[0]).not.toHaveProperty("image");
		});

		test("a picture header without the capability still sends none", async () => {
			await push([book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })]);
			const answer = await pull(new Map([[bookPictureKey(ID), "1000"]]), APP_3_0_5);
			expect(answer.books[0]).not.toHaveProperty("customCover");
			expect(answer.books[0]).not.toHaveProperty("customCoverUpdatedAt");
		});

		test("its push keeps the pictures a newer device picked", async () => {
			await push(
				[book({ customCover: PNG_A, customCoverUpdatedAt: 2_000 })],
				[entry({ image: PNG_A })],
			);
			await push(
				[book({ updatedAt: 5_000 })],
				[entry({ notes: "edited on 3.0.5", updatedAt: 2_000 })],
				APP_3_0_5,
			);
			const answer = await pull();
			expect(answer.books[0]).toMatchObject({ customCover: PNG_A, customCoverUpdatedAt: 2_000 });
			expect(answer.glossaryEntries[0]).toMatchObject({ notes: "edited on 3.0.5", image: PNG_A });
		});
	});

	describe("glossary pictures count toward the content quota (LESE-412.3)", () => {
		afterAll(() => vi.unstubAllEnvs());

		test("a picture past the quota is refused and the stored one stays", async () => {
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(PNG_A.length + PNG_B.length - 1));
			await push([], [entry({ image: PNG_A })]);
			const res = await push(
				[],
				[entry({ image: PNG_A }), entry({ entryId: "gloss-2", image: PNG_B })],
			);
			expect(res.ok).toBe(true);
			const stamps = (await res.json()) as { refusedGlossaryImageIds?: string[] };
			expect(stamps.refusedGlossaryImageIds).toEqual(["gloss-2"]);
			const rows = await db
				.select()
				.from(syncGlossaryEntries)
				.where(eq(syncGlossaryEntries.userId, userId));
			expect(rows.find((r) => r.entryId === "gloss-1")?.image).toBe(PNG_A);
			expect(rows.find((r) => r.entryId === "gloss-2")?.image ?? null).toBeNull();
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "");
		});

		test("a glossary picture leaves less room for a book cover", async () => {
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(PNG_A.length + 20));
			await push([], [entry({ image: PNG_A })]);
			const res = await push([
				book({ content: "", wordCount: 0, customCover: PNG_B, customCoverUpdatedAt: 2_000 }),
			]);
			expect(res.status).toBe(413);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "");
		});
	});
});
