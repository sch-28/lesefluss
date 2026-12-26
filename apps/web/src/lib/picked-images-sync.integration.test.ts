// @vitest-environment node
//
// LESE-332 / LESE-16: a picked book cover and a glossary picture through the real
// sync route against Postgres. Skipped when DATABASE_URL is unset;
// `bash scripts/integration-pg.sh` provides one.
import { randomUUID } from "node:crypto";
import type { SyncBook, SyncGlossaryEntry, SyncPayload, SyncResponse } from "@lesefluss/core";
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

const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1" };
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

	async function push(books: unknown[], glossaryEntries: unknown[] = []) {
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
				headers: { "Content-Type": "application/json", ...APP },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: userId } },
		});
	}

	async function pull(): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers: APP }),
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
});
