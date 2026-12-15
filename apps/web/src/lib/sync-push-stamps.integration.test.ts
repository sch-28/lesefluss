// @vitest-environment node
//
// What a push answers about the stamps it clamped, through the sync route,
// against a real Postgres database. Skipped when DATABASE_URL is unset; point it
// at a throwaway database.
import { randomUUID } from "node:crypto";
import type {
	ContentQuotaExceeded,
	SyncBook,
	SyncPayload,
	SyncPushStamps,
	SyncResponse,
	SyncSettings,
} from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBookCopy, syncBooks, syncSettings } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
// The handlers are called directly with a user; auth would need OAuth env to even load.
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const SERVER_NOW = Date.UTC(2026, 10, 6, 12);
const AHEAD = 60 * 60_000;

describe.skipIf(!hasDb)("sync push stamps (integration)", () => {
	const userId = `test-push-stamps-${randomUUID().slice(0, 8)}`;
	const bookId = "5eed0001";

	beforeAll(async () => {
		await db.insert(user).values({ id: userId, name: "Stamps", email: `${userId}@example.test` });
	});

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(SERVER_NOW);
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
	});

	afterEach(async () => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		await db.delete(syncBookCopy).where(eq(syncBookCopy.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await db.delete(syncSettings).where(eq(syncSettings.userId, userId));
	});

	afterAll(async () => {
		await db.delete(user).where(eq(user.id, userId));
	});

	function book(wordPosition: number, stamp: number): SyncBook {
		return {
			bookId,
			title: "Book",
			author: null,
			fileSize: 0,
			wordCount: 1000,
			wordPosition,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: stamp,
			metadataUpdatedAt: stamp,
		};
	}

	function settings(wpm: number, stamp: number): SyncSettings {
		return {
			wpm,
			delayComma: 2,
			delayPeriod: 3,
			accelStart: 2,
			accelRate: 0.1,
			xOffset: 30,
			focalLetterColor: "#ff0000",
			wordOffset: 5,
			readerTheme: "sepia",
			readerFontSize: 18,
			readerFontFamily: "serif",
			readerBold: true,
			readerTextAlign: "justify",
			readerRuler: true,
			readerRulerLines: 2,
			readerLineSpacing: 1.8,
			readerMargin: 20,
			readerLetterSpacing: 0.04,
			readerWordSpacing: 0.16,
			readerParagraphSpacing: 1.6,
			showReadingTime: true,
			showLiveWpm: true,
			speedWindow: "30d",
			readerActiveWordUnderline: false,
			readerGlossaryUnderline: true,
			defaultReaderMode: "scroll",
			paginationStyle: "page",
			updatedAt: stamp,
		};
	}

	function push(books: SyncBook[], pushedSettings: SyncSettings | null = null) {
		const payload: SyncPayload = {
			books,
			settings: pushedSettings,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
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

	async function storedBook() {
		const [b] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		return b;
	}

	async function stored() {
		const [b] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		const [s] = await db.select().from(syncSettings).where(eq(syncSettings.userId, userId));
		return { wordPosition: b?.wordPosition, wpm: s?.wpm };
	}

	test("a clock running ahead gets the clamped stamps back, and once it adopts them it cannot override a newer write from another device", async () => {
		const fast = SERVER_NOW + AHEAD;
		const res = await push([book(100, fast)], settings(400, fast));
		expect(res.status).toBe(200);
		const stamps = (await res.json()) as SyncPushStamps;
		expect(stamps).toEqual({
			books: [{ bookId, updatedAt: SERVER_NOW, metadataUpdatedAt: SERVER_NOW }],
			settingsUpdatedAt: SERVER_NOW,
		});

		vi.setSystemTime(SERVER_NOW + 60_000);
		const other = await push([book(500, SERVER_NOW + 60_000)], settings(500, SERVER_NOW + 60_000));
		expect(other.status).toBe(204);

		vi.setSystemTime(SERVER_NOW + 120_000);
		const adopted = stamps.books[0]?.updatedAt ?? 0;
		const again = await push([book(100, adopted)], settings(400, stamps.settingsUpdatedAt ?? 0));
		expect(await again.json()).toEqual({
			books: [],
			settingsUpdatedAt: null,
			stalePositionBookIds: [bookId],
		});
		expect(await stored()).toEqual({ wordPosition: 500, wpm: 500 });
	});

	test("a clock running ahead that keeps its own stamps overrides the newer write: why the stamps go back", async () => {
		const fast = SERVER_NOW + AHEAD;
		await push([book(100, fast)], settings(400, fast));
		vi.setSystemTime(SERVER_NOW + 60_000);
		await push([book(500, SERVER_NOW + 60_000)], settings(500, SERVER_NOW + 60_000));
		vi.setSystemTime(SERVER_NOW + 120_000);
		await push([book(100, fast)], settings(400, fast));
		expect(await stored()).toEqual({ wordPosition: 100, wpm: 400 });
	});

	test("correct clocks: no stamps come back, the newer write wins, and the older is told so", async () => {
		const first = await push([book(100, SERVER_NOW - 2000)], settings(400, SERVER_NOW - 2000));
		expect(first.status).toBe(204);
		const newer = await push([book(500, SERVER_NOW - 1000)], settings(500, SERVER_NOW - 1000));
		expect(newer.status).toBe(204);
		const stale = await push([book(100, SERVER_NOW - 2000)], settings(400, SERVER_NOW - 2000));
		expect(await stale.json()).toEqual({
			books: [],
			settingsUpdatedAt: null,
			stalePositionBookIds: [bookId],
		});
		expect(await stored()).toEqual({ wordPosition: 500, wpm: 500 });
	});

	test("the pull carries the server's time", async () => {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync"),
			context: { user: { id: userId } },
		});
		expect(((await res.json()) as SyncResponse).serverTime).toBe(SERVER_NOW);
	});

	test("an offline edit a fast clock stamped with server time loses to a newer edit from another device", async () => {
		const offlineEdit = SERVER_NOW;
		vi.setSystemTime(SERVER_NOW + 20 * 60_000);
		await push([book(500, SERVER_NOW + 20 * 60_000)], settings(500, SERVER_NOW + 20 * 60_000));
		vi.setSystemTime(SERVER_NOW + 40 * 60_000);
		const late = await push([book(100, offlineEdit)], settings(400, offlineEdit));
		expect(((await late.json()) as SyncPushStamps).stalePositionBookIds).toEqual([bookId]);
		expect(await stored()).toEqual({ wordPosition: 500, wpm: 500 });
	});

	test("the same offline edit stamped with the fast clock overrides it: why the offset exists", async () => {
		const offlineEdit = SERVER_NOW + AHEAD;
		vi.setSystemTime(SERVER_NOW + 20 * 60_000);
		await push([book(500, SERVER_NOW + 20 * 60_000)], settings(500, SERVER_NOW + 20 * 60_000));
		vi.setSystemTime(SERVER_NOW + 40 * 60_000);
		await push([book(100, offlineEdit)], settings(400, offlineEdit));
		expect(await stored()).toEqual({ wordPosition: 100, wpm: 400 });
	});

	test("only the clamped books are listed", async () => {
		const other = { ...book(50, SERVER_NOW - 1000), bookId: "5eed0002" };
		const res = await push([book(100, SERVER_NOW + AHEAD), other]);
		const stamps = (await res.json()) as SyncPushStamps;
		expect(stamps.books.map((b) => b.bookId)).toEqual([bookId]);
		expect(stamps.settingsUpdatedAt).toBeNull();
	});

	test("a push over the content quota still carries the clamped stamps in its 413", async () => {
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "100");
		const fast = SERVER_NOW + AHEAD;
		const tooBig = { ...book(0, SERVER_NOW - 1000), bookId: "5eed0003", content: "x".repeat(200) };
		const res = await push([book(100, fast), tooBig], settings(400, fast));
		expect(res.status).toBe(413);
		const body = (await res.json()) as ContentQuotaExceeded;
		expect(body.rejectedContentBookIds).toEqual(["5eed0003"]);
		expect(body.stamps).toEqual({
			books: [{ bookId, updatedAt: SERVER_NOW, metadataUpdatedAt: SERVER_NOW }],
			settingsUpdatedAt: SERVER_NOW,
		});
	});

	describe("a position compared with the stored one", () => {
		test("a tie takes the pushed word and reports nothing", async () => {
			const stamp = SERVER_NOW - 1000;
			await push([book(100, stamp)]);
			const res = await push([book(200, stamp)]);
			expect(res.status).toBe(204);
			expect((await stored()).wordPosition).toBe(200);
		});

		test("an older position is listed, and the stored word and revision stay", async () => {
			await push([book(500, SERVER_NOW - 1000)]);
			const res = await push([book(100, SERVER_NOW - 2000)]);
			expect(((await res.json()) as SyncPushStamps).stalePositionBookIds).toEqual([bookId]);
			const row = await storedBook();
			expect(row?.wordPosition).toBe(500);
			expect(row?.updatedAt.getTime()).toBe(SERVER_NOW - 1000);
		});

		test("an older push with the same word is not stale", async () => {
			await push([book(500, SERVER_NOW - 1000)]);
			const res = await push([book(500, SERVER_NOW - 2000)]);
			expect(res.status).toBe(204);
		});
	});

	describe("a position past the end of the text", () => {
		test("is rejected on a stored book, which keeps its word and revision", async () => {
			await push([book(100, SERVER_NOW - 2000)]);
			const res = await push([book(5000, SERVER_NOW - 1000)]);
			expect(res.status).toBe(200);
			expect(((await res.json()) as SyncPushStamps).rejectedPositionBookIds).toEqual([bookId]);
			const row = await storedBook();
			expect(row?.wordPosition).toBe(100);
			expect(row?.updatedAt.getTime()).toBe(SERVER_NOW - 2000);
		});

		test("still lets the book's metadata through", async () => {
			await push([book(100, SERVER_NOW - 2000)]);
			await push([{ ...book(5000, SERVER_NOW - 2000), metadataUpdatedAt: SERVER_NOW - 1000 }]);
			const row = await storedBook();
			expect(row?.metadataUpdatedAt?.getTime()).toBe(SERVER_NOW - 1000);
			expect(row?.wordPosition).toBe(100);
		});

		test("is rejected on a new book, which starts at its first word", async () => {
			const res = await push([book(5000, SERVER_NOW - 1000)]);
			expect(((await res.json()) as SyncPushStamps).rejectedPositionBookIds).toEqual([bookId]);
			const row = await storedBook();
			expect(row?.wordPosition).toBe(0);
			expect(row?.updatedAt.getTime()).toBe(0);
		});

		test("is accepted at the word count itself, the end of the book", async () => {
			const res = await push([book(1000, SERVER_NOW - 1000)]);
			expect(res.status).toBe(204);
			expect((await stored()).wordPosition).toBe(1000);
		});

		test("beyond what the column holds is rejected without failing the push", async () => {
			const huge = { ...book(3_000_000_000, SERVER_NOW - 1000), wordCount: null };
			const res = await push([huge], settings(400, SERVER_NOW - 1000));
			expect(res.status).toBe(200);
			expect(((await res.json()) as SyncPushStamps).rejectedPositionBookIds).toEqual([bookId]);
			expect(await stored()).toEqual({ wordPosition: 0, wpm: 400 });
		});

		test("does not matter on a deleted book", async () => {
			const res = await push([{ ...book(5000, SERVER_NOW - 1000), deleted: true }]);
			expect(res.status).toBe(204);
		});
	});

	describe("a pushed place (LESE-413.2)", () => {
		const placed = (rev: number): SyncBook => ({
			...book(0, SERVER_NOW - 2000),
			sourceConnectorId: null,
			sourcePath: null,
			placeUpdatedAt: rev,
		});

		test("is answered as placed when the server keeps it", async () => {
			const res = await push([placed(SERVER_NOW - 1000)]);
			expect(res.status).toBe(200);
			expect(((await res.json()) as SyncPushStamps).placedBookIds).toEqual([bookId]);
		});

		test("is not answered as placed when a newer place is stored", async () => {
			await push([placed(SERVER_NOW - 1000)]);
			const olderMove = {
				...placed(SERVER_NOW - 2000),
				sourceConnectorId: "c0ffee01",
				sourcePath: "comics/7.cbz",
			};
			const res = await push([olderMove]);
			const stamps: SyncPushStamps = res.status === 204 ? {} : await res.json();
			expect(stamps.placedBookIds ?? []).toEqual([]);
		});
	});

	describe("a released 2.2 client", () => {
		// Copied from v2.2.0 packages/core/src/sync.ts: what that build parses a 200 with.
		const epochMs = () => z.number().int().nonnegative().max(8.64e15);
		const pushStampsV22 = z.object({
			books: z
				.array(
					z.object({
						bookId: z.string(),
						updatedAt: epochMs(),
						metadataUpdatedAt: epochMs(),
						seriesUpdatedAt: epochMs().optional(),
					}),
				)
				.max(50_000),
			settingsUpdatedAt: epochMs().nullable(),
		});

		/** A 2.2 push: client stamps, none of the fields added since. */
		function bookV22(wordPosition: number, stamp: number): SyncBook {
			const { contentRev: _rev, ...rest } = book(wordPosition, stamp) as SyncBook & {
				contentRev?: number;
			};
			return rest;
		}

		test("reads the answer to a stale push, and the newer position stays", async () => {
			await push([bookV22(500, SERVER_NOW - 1000)]);
			const res = await push([bookV22(100, SERVER_NOW - 2000)], settings(400, SERVER_NOW - 2000));
			const parsed = pushStampsV22.safeParse(await res.json());
			expect(parsed.success).toBe(true);
			expect(parsed.data).toEqual({ books: [], settingsUpdatedAt: null });
			expect((await stored()).wordPosition).toBe(500);
		});

		test("reads the answer to a rejected position, which the server did not store", async () => {
			await push([bookV22(100, SERVER_NOW - 2000)]);
			const res = await push([bookV22(5000, SERVER_NOW - 1000)]);
			expect(pushStampsV22.safeParse(await res.json()).success).toBe(true);
			expect((await stored()).wordPosition).toBe(100);
		});

		test("keeps a newer position it pushes, with its own clock's stamp", async () => {
			await push([bookV22(100, SERVER_NOW - 2000)]);
			const res = await push([bookV22(300, SERVER_NOW - 1000)]);
			expect(res.status).toBe(204);
			const row = await storedBook();
			expect(row?.wordPosition).toBe(300);
			expect(row?.updatedAt.getTime()).toBe(SERVER_NOW - 1000);
		});
	});
});
