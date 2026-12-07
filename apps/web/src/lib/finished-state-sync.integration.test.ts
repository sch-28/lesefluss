// @vitest-environment node
//
// LESE-327: the stored finish through the real sync route against Postgres.
// Skipped when DATABASE_URL is unset; `bash scripts/integration-pg.sh` provides one.
import { randomUUID } from "node:crypto";
import type { SyncBook, SyncPayload, SyncResponse } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBooks } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1,page-books:v1" };
const ID = "ab327001";
const ADDED = Date.UTC(2026, 0, 1);

describe.skipIf(!hasDb)("the stored finish through sync (integration)", () => {
	const userId = `test-finish-${randomUUID().slice(0, 8)}`;
	const wipe = () => db.delete(syncBooks).where(eq(syncBooks.userId, userId));

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Finish", email: `${userId}@example.test` });
	});
	beforeEach(wipe);
	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(eq(user.id, userId));
	});

	async function push(books: unknown[]) {
		const payload = {
			books,
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		} as unknown as SyncPayload;
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...APP },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
	}

	async function pulled() {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers: APP }),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
		return ((await res.json()) as SyncResponse).books.find((b) => b.bookId === ID);
	}

	/** A client from before the stored finish: no `finishedUpdatedAt`. */
	const legacyBook = (overrides: Partial<SyncBook> = {}) => ({
		bookId: ID,
		title: "Book",
		author: null,
		fileSize: 0,
		wordCount: 1000,
		wordPosition: 10,
		content: "",
		deleted: false,
		addedAt: ADDED,
		updatedAt: ADDED + 1000,
		metadataUpdatedAt: ADDED,
		...overrides,
	});
	const appBook = (overrides: Partial<SyncBook> = {}) =>
		legacyBook({ finishedAt: null, finishedUpdatedAt: 0, ...overrides });

	test("a client without the finished state keeps the old percent rule, within its bounds", async () => {
		await push([legacyBook({ wordPosition: 960, updatedAt: ADDED + 2000 })]);
		const book = await pulled();
		expect(book?.finishedAt).toBeGreaterThanOrEqual(ADDED);
		expect(book?.finishedAt).toBeLessThanOrEqual(Date.now());
	});

	test("an app at 96 % with its end not read leaves the book unfinished", async () => {
		await push([appBook({ wordPosition: 960, updatedAt: ADDED + 2000 })]);
		expect((await pulled())?.finishedAt ?? null).toBeNull();
	});

	test("Mark as finished syncs with its time and revision; Mark as not finished reverses it", async () => {
		const at = ADDED + 5000;
		await push([appBook({ finishedAt: at, finishedUpdatedAt: at })]);
		expect(await pulled()).toMatchObject({ finishedAt: at, finishedUpdatedAt: at });
		await push([appBook({ finishedAt: null, finishedUpdatedAt: at + 1 })]);
		expect((await pulled())?.finishedAt ?? null).toBeNull();
	});

	test("an older revision, or a client without one, never undoes Mark as not finished", async () => {
		const at = ADDED + 5000;
		await push([appBook({ finishedAt: at, finishedUpdatedAt: at })]);
		await push([appBook({ finishedAt: null, finishedUpdatedAt: at + 10 })]);
		await push([appBook({ finishedAt: at, finishedUpdatedAt: at + 5 })]);
		await push([legacyBook({ wordPosition: 990, updatedAt: ADDED + 9000 })]);
		expect((await pulled())?.finishedAt ?? null).toBeNull();
	});

	test("a finish is never dated in the future or before the book was added", async () => {
		await push([appBook({ finishedAt: Date.now() + 86_400_000, finishedUpdatedAt: ADDED + 10 })]);
		expect((await pulled())?.finishedAt).toBeLessThanOrEqual(Date.now());
		await wipe();
		await push([appBook({ finishedAt: ADDED - 86_400_000, finishedUpdatedAt: ADDED + 10 })]);
		expect((await pulled())?.finishedAt).toBe(ADDED);
	});

	test("a finished book moved back stays finished", async () => {
		const at = ADDED + 5000;
		await push([appBook({ wordPosition: 999, finishedAt: at, finishedUpdatedAt: at })]);
		await push([
			appBook({ wordPosition: 20, updatedAt: ADDED + 9000, finishedAt: at, finishedUpdatedAt: at }),
		]);
		expect((await pulled())?.finishedAt).toBe(at);
	});
});
