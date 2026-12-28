// @vitest-environment node
//
// A pull reads one snapshot: a raise committed between its reads must not mix
// the new text into the old revision's maps. Skipped when DATABASE_URL is
// unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type { BookRevisionMap, SyncBook, SyncPayload, SyncResponse } from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBookRevisions, syncBooks, syncSettings } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const between = vi.hoisted(() => ({ commit: null as null | (() => Promise<void>) }));

vi.mock("~/lib/book-revisions", async (importOriginal) => {
	const original = await importOriginal<typeof import("~/lib/book-revisions")>();
	return {
		...original,
		revisionMapsBetween: async (...args: Parameters<typeof original.revisionMapsBetween>) => {
			const commit = between.commit;
			between.commit = null;
			await commit?.();
			return original.revisionMapsBetween(...args);
		},
	};
});

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const REVS = { "X-Sync-Capabilities": "book-revisions" };
const BOOK = "dddd0004";
const REV1_TEXT = "one two three four five";
const REV2_TEXT = "one two inserted three five six";
const REV3_TEXT = "an entirely different third text";
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 1 },
		{ from: 4, to: 4, length: 1 },
	],
};

describe.skipIf(!hasDb)("pull consistency (integration)", () => {
	const userId = `test-pull-snap-${randomUUID().slice(0, 8)}`;

	async function wipe() {
		await db.delete(syncSettings).where(eq(syncSettings.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await db.delete(syncBookRevisions).where(eq(syncBookRevisions.originUserId, userId));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Snapshot", email: `${userId}@example.test` });
	});

	beforeEach(wipe);

	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(inArray(user.id, [userId]));
	});

	async function push(books: SyncBook[]) {
		const payload: SyncPayload = {
			books,
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		};
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...REVS },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
	}

	async function pull(headers: Record<string, string>): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	const book = (overrides: Partial<SyncBook> = {}): SyncBook => ({
		bookId: BOOK,
		title: "Snapshot",
		author: null,
		fileSize: REV1_TEXT.length,
		wordCount: 5,
		wordPosition: 0,
		content: REV1_TEXT,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1_000,
		...overrides,
	});

	test("an account whose clients never sent an ambience mix pulls no mix, not a null", async () => {
		const settings = { userId, wpm: 300, fontSize: 18, updatedAt: new Date(1_000) };
		await db.insert(syncSettings).values(settings as typeof syncSettings.$inferInsert);
		expect((await pull(REVS)).settings).not.toHaveProperty("ambienceMix");

		const ambienceMix = '{"master":0.5,"layers":{"whales":0.3}}';
		await db.update(syncSettings).set({ ambienceMix }).where(eq(syncSettings.userId, userId));
		expect((await pull(REVS)).settings).toMatchObject({ ambienceMix });
	});

	test("a raise committed between the pull's reads reaches it on the next pull, never mixed in", async () => {
		await push([book()]);
		await push([
			book({
				content: REV2_TEXT,
				fileSize: REV2_TEXT.length,
				wordCount: 6,
				contentRev: 2,
				revisionMap: REV2_MAP,
				updatedAt: 2_000,
			}),
		]);
		between.commit = async () => {
			await db
				.update(syncBooks)
				.set({ content: REV3_TEXT, contentRev: 3, textRev: 3 })
				.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, BOOK)));
			await db.insert(syncBookRevisions).values({
				originUserId: userId,
				originBookId: BOOK,
				rev: 3,
				fromRev: 2,
				runs: [{ from: 0, to: 0, length: 1 }],
				contentHash: "0".repeat(64),
			});
		};

		const during = await pull({ ...REVS, "X-Sync-Have": BOOK });
		expect(between.commit).toBeNull();
		expect(during.books[0]).toMatchObject({ contentRev: 2, content: REV2_TEXT });
		expect(during.books[0]?.revisionMaps?.map((m) => m.fromRev)).toEqual([1]);

		const after = await pull({ ...REVS, "X-Sync-Have": BOOK });
		expect(after.books[0]).toMatchObject({ contentRev: 3, content: REV3_TEXT });
		expect(after.books[0]?.revisionMaps?.map((m) => m.fromRev)).toEqual([1, 2]);
	});
});
