// @vitest-environment node
//
// Pushes from a client that still holds a book at an older revision, and
// pushes too large for one statement.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type {
	BookRevisionMap,
	SyncBook,
	SyncGlossaryEntry,
	SyncHighlight,
	SyncPayload,
	SyncReadingSession,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	syncBookRevisions,
	syncBooks,
	syncGlossaryEntries,
	syncHighlights,
	syncReadingSessions,
} from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const REVS = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions" };
const BOOK = "eeee0072";
const BIG_BOOK = "eeee0073";
const REV1_TEXT = "one two three four five";
const REV2_TEXT = "one two inserted three four five";
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 3 },
	],
};

describe.skipIf(!hasDb)("pushes a single statement cannot carry (integration)", () => {
	const owner = `test-held-${randomUUID().slice(0, 8)}`;

	async function push(body: Partial<SyncPayload>) {
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...REVS },
				body: JSON.stringify({
					books: [],
					settings: null,
					highlights: [],
					glossaryEntries: [],
					series: [],
					readingSessions: [],
					...body,
				}),
			}),
			context: { user: { id: owner } },
		});
		expect(res.status).toBeLessThan(300);
	}

	function book(overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: BOOK,
			title: "Held",
			author: null,
			fileSize: REV1_TEXT.length,
			wordCount: 5,
			wordPosition: 0,
			content: REV1_TEXT,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000,
			...overrides,
		};
	}

	function highlight(overrides: Partial<SyncHighlight>): SyncHighlight {
		return {
			highlightId: "h",
			bookId: BOOK,
			startWord: 0,
			startCharInWord: 0,
			endWord: 0,
			endCharInWord: 0,
			color: "yellow",
			note: null,
			text: "x",
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
			...overrides,
		};
	}

	async function liveHighlightIds(bookId = BOOK) {
		const rows = await db
			.select({ id: syncHighlights.highlightId })
			.from(syncHighlights)
			.where(
				and(
					eq(syncHighlights.userId, owner),
					eq(syncHighlights.bookId, bookId),
					eq(syncHighlights.deleted, false),
				),
			)
			.orderBy(syncHighlights.highlightId);
		return rows.map((r) => r.id);
	}

	const glossaryEntry: SyncGlossaryEntry = {
		entryId: "g-one",
		bookId: BOOK,
		label: "One",
		notes: null,
		color: "blue",
		hideMarker: false,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
	};

	function session(i: number): SyncReadingSession {
		return {
			sessionId: `s-${i}`,
			bookId: BIG_BOOK,
			mode: "scroll",
			startedAt: 1_000 + i,
			endedAt: 2_000 + i,
			durationMs: 1_000,
			wordsRead: 1,
			startWord: 0,
			endWord: 1,
			furthestWord: null,
			wpmAvg: 200,
			updatedAt: 1_000,
		};
	}

	async function count(table: typeof syncReadingSessions | typeof syncBooks) {
		return (await db.select().from(table).where(eq(table.userId, owner))).length;
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: owner, name: "Held", email: `${owner}@example.test` });
		await push({
			books: [book()],
			glossaryEntries: [glossaryEntry],
			highlights: [
				highlight({ highlightId: "h-kept", startWord: 1, endWord: 1 }),
				highlight({ highlightId: "h-gone", startWord: 4, endWord: 4 }),
			],
		});
		// Another device re-imports, highlights on revision 2 and deletes "h-gone".
		await push({
			books: [
				book({
					content: REV2_TEXT,
					fileSize: REV2_TEXT.length,
					wordCount: 6,
					contentRev: 2,
					revisionMap: REV2_MAP,
					updatedAt: 2_000,
				}),
			],
			glossaryEntries: [glossaryEntry],
			highlights: [
				highlight({ highlightId: "h-kept", startWord: 1, endWord: 1 }),
				highlight({
					highlightId: "h-gone",
					startWord: 5,
					endWord: 5,
					deleted: true,
					updatedAt: 3_000,
				}),
				highlight({ highlightId: "h-new", startWord: 2, endWord: 2, updatedAt: 3_000 }),
			],
		});
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(syncHighlights).where(eq(syncHighlights.userId, owner));
		await db.delete(syncGlossaryEntries).where(eq(syncGlossaryEntries.userId, owner));
		await db.delete(syncReadingSessions).where(eq(syncReadingSessions.userId, owner));
		await db.delete(syncBooks).where(eq(syncBooks.userId, owner));
		await db.delete(syncBookRevisions).where(eq(syncBookRevisions.originUserId, owner));
		await db.delete(user).where(inArray(user.id, [owner]));
	});

	test("a device still holding revision 1 neither deletes nor revives what revision 2 has", async () => {
		// A reader kept open on revision 1 holds the book back, with its stale highlight set.
		await push({
			books: [book({ content: undefined, contentRev: 1, updatedAt: 4_000 })],
			glossaryEntries: [glossaryEntry],
			highlights: [
				highlight({ highlightId: "h-kept", startWord: 1, endWord: 1 }),
				highlight({ highlightId: "h-gone", startWord: 4, endWord: 4 }),
			],
		});
		expect(await liveHighlightIds()).toEqual(["h-kept", "h-new"]);
	});

	test("an empty list from it deletes nothing of what revision 2 has either", async () => {
		await push({
			books: [book({ content: undefined, contentRev: 1, updatedAt: 4_000 })],
			glossaryEntries: [glossaryEntry],
			highlights: [],
		});
		expect(await liveHighlightIds()).toEqual(["h-kept", "h-new"]);
	});

	test("its glossary is no held set: an entry it deleted is deleted", async () => {
		await push({
			books: [book({ content: undefined, contentRev: 1, updatedAt: 4_000 })],
			highlights: [highlight({ highlightId: "h-kept", startWord: 1, endWord: 1 })],
		});
		const [entry] = await db
			.select({ deleted: syncGlossaryEntries.deleted })
			.from(syncGlossaryEntries)
			.where(and(eq(syncGlossaryEntries.userId, owner), eq(syncGlossaryEntries.entryId, "g-one")));
		expect(entry).toEqual({ deleted: true });
	});

	test("a push carrying 5000 highlights lands whole", async () => {
		await push({
			books: [book({ bookId: BIG_BOOK, updatedAt: 1_000 })],
			highlights: Array.from({ length: 5000 }, (_, i) =>
				highlight({ highlightId: `big-${String(i).padStart(4, "0")}`, bookId: BIG_BOOK }),
			),
		});
		expect(await liveHighlightIds(BIG_BOOK)).toHaveLength(5000);
		// The push lists only BIG_BOOK: it speaks for no other book's highlights.
		expect(await liveHighlightIds()).toEqual(["h-kept", "h-new"]);
	});

	test("a push carrying 5000 sittings lands whole", async () => {
		await push({ readingSessions: Array.from({ length: 5000 }, (_, i) => session(i)) });
		expect(await count(syncReadingSessions)).toBe(5000);
	});

	test("a push carrying 2000 books lands whole", async () => {
		const before = await count(syncBooks);
		await push({
			books: Array.from({ length: 2000 }, (_, i) =>
				book({ bookId: `b${i.toString(16).padStart(7, "0")}`, content: undefined }),
			),
		});
		expect(await count(syncBooks)).toBe(before + 2000);
	});
});
