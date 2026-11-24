// @vitest-environment node
//
// LESE-248: what a push leaves out deletes only what the pushing client spoke
// for. Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	SYNC_HAVE_REVS_HEADER,
	type SyncBook,
	type SyncGlossaryEntry,
	type SyncHighlight,
	type SyncResponse,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBookRevisions, syncBooks, syncGlossaryEntries, syncHighlights } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";
import { Route as PullRoute } from "~/routes/api/sync/pull";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const handlersOf = (route: { options: { server?: unknown } }) =>
	(route.options.server as { handlers: Record<string, Handler> }).handlers;
const syncHandlers = handlersOf(SyncRoute);
const pullHandlers = handlersOf(PullRoute);

/** What a 3.0 build sends; a released 2.2 build sends no capabilities header. */
const APP_3_0 = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1" };
const APP_2_2 = {};
const KEPT = "ab248001";
const LEFT_OUT = "ab248002";

describe.skipIf(!hasDb)("absence from a push (integration)", () => {
	const userId = `test-absence-${randomUUID().slice(0, 8)}`;

	async function wipe() {
		await db.delete(syncHighlights).where(eq(syncHighlights.userId, userId));
		await db.delete(syncGlossaryEntries).where(eq(syncGlossaryEntries.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await db.delete(syncBookRevisions).where(eq(syncBookRevisions.originUserId, userId));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Absence", email: `${userId}@example.test` });
	});
	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(inArray(user.id, [userId]));
	});

	async function push(body: Record<string, unknown>, headers: Record<string, string> = APP_3_0) {
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...headers },
				body: JSON.stringify({
					books: [],
					settings: null,
					series: [],
					readingSessions: [],
					...body,
				}),
			}),
			context: { user: { id: userId } },
		});
		expect(res.status).toBeLessThan(300);
	}

	function book(bookId: string, overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId,
			title: bookId,
			author: null,
			fileSize: 23,
			wordCount: 5,
			wordPosition: 0,
			content: "one two three four five",
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000,
			...overrides,
		};
	}

	function highlight(highlightId: string, bookId: string): SyncHighlight {
		return {
			highlightId,
			bookId,
			startWord: 1,
			startCharInWord: 0,
			endWord: 1,
			endCharInWord: 0,
			color: "yellow",
			note: null,
			text: "two",
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	function entry(entryId: string, bookId: string | null): SyncGlossaryEntry {
		return {
			entryId,
			bookId,
			label: entryId,
			notes: null,
			color: "blue",
			hideMarker: false,
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	const allHighlights = [highlight("h-kept", KEPT), highlight("h-left-out", LEFT_OUT)];
	const allEntries = [
		entry("g-kept", KEPT),
		entry("g-left-out", LEFT_OUT),
		entry("g-global", null),
	];

	async function liveHighlights() {
		const rows = await db
			.select({ id: syncHighlights.highlightId })
			.from(syncHighlights)
			.where(and(eq(syncHighlights.userId, userId), eq(syncHighlights.deleted, false)))
			.orderBy(syncHighlights.highlightId);
		return rows.map((r) => r.id);
	}

	async function liveEntries() {
		const rows = await db
			.select({ id: syncGlossaryEntries.entryId })
			.from(syncGlossaryEntries)
			.where(and(eq(syncGlossaryEntries.userId, userId), eq(syncGlossaryEntries.deleted, false)))
			.orderBy(syncGlossaryEntries.entryId);
		return rows.map((r) => r.id);
	}

	beforeEach(async () => {
		await wipe();
		await push({
			books: [book(KEPT), book(LEFT_OUT)],
			highlights: allHighlights,
			glossaryEntries: allEntries,
		});
	});

	test("a push that leaves a book out keeps that book's highlights and glossary entries", async () => {
		await push({
			books: [book(KEPT, { content: undefined })],
			highlights: [highlight("h-kept", KEPT)],
			glossaryEntries: [entry("g-kept", KEPT), entry("g-global", null)],
		});
		expect(await liveHighlights()).toEqual(["h-kept", "h-left-out"]);
		expect(await liveEntries()).toEqual(["g-global", "g-kept", "g-left-out"]);
	});

	test("a push that lists no book at all deletes no book's highlights", async () => {
		await push({ highlights: [], glossaryEntries: [entry("g-global", null)] });
		expect(await liveHighlights()).toEqual(["h-kept", "h-left-out"]);
		expect(await liveEntries()).toEqual(["g-global", "g-kept", "g-left-out"]);
	});

	test("a released 2.2 app with highlight and glossary sync off deletes nothing", async () => {
		await push(
			{
				books: [book(KEPT, { content: undefined }), book(LEFT_OUT, { content: undefined })],
				highlights: [],
				glossaryEntries: [],
			},
			APP_2_2,
		);
		expect(await liveHighlights()).toEqual(["h-kept", "h-left-out"]);
		expect(await liveEntries()).toEqual(["g-global", "g-kept", "g-left-out"]);
	});

	test("a released 2.2 app still deletes a highlight it left out of a list it sends", async () => {
		await push(
			{
				books: [book(KEPT, { content: undefined }), book(LEFT_OUT, { content: undefined })],
				highlights: [highlight("h-kept", KEPT)],
				glossaryEntries: [entry("g-kept", KEPT), entry("g-global", null)],
			},
			APP_2_2,
		);
		expect(await liveHighlights()).toEqual(["h-kept"]);
		expect(await liveEntries()).toEqual(["g-global", "g-kept"]);
	});

	test("a push without the highlights or glossary field deletes nothing", async () => {
		await push({
			books: [book(KEPT, { content: undefined }), book(LEFT_OUT, { content: undefined })],
		});
		expect(await liveHighlights()).toEqual(["h-kept", "h-left-out"]);
		expect(await liveEntries()).toEqual(["g-global", "g-kept", "g-left-out"]);
	});

	test("a 3.0 app that deleted a highlight and glossary entries of a book it lists deletes them", async () => {
		await push({
			books: [book(KEPT, { content: undefined }), book(LEFT_OUT, { content: undefined })],
			highlights: [highlight("h-kept", KEPT)],
			glossaryEntries: [entry("g-kept", KEPT)],
		});
		expect(await liveHighlights()).toEqual(["h-kept"]);
		expect(await liveEntries()).toEqual(["g-kept"]);
	});

	test("a 3.0 app's empty lists with its books listed delete them all (delete all highlights)", async () => {
		await push({
			books: [book(KEPT, { content: undefined }), book(LEFT_OUT, { content: undefined })],
			highlights: [],
			glossaryEntries: [],
		});
		expect(await liveHighlights()).toEqual([]);
		expect(await liveEntries()).toEqual([]);
	});

	test("a book deleted on a 3.0 app takes its highlights and glossary entries along", async () => {
		await push({
			books: [
				book(KEPT, { content: undefined }),
				book(LEFT_OUT, { content: undefined, deleted: true, updatedAt: 2_000 }),
			],
			highlights: [highlight("h-kept", KEPT)],
			glossaryEntries: [entry("g-kept", KEPT), entry("g-global", null)],
		});
		expect(await liveHighlights()).toEqual(["h-kept"]);
		expect(await liveEntries()).toEqual(["g-global", "g-kept"]);
	});

	async function pullBothWays(have: string[], haveRevs: string) {
		const byHeader = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync?sessionTombstonesSince=0", {
				headers: { ...APP_3_0, "X-Sync-Have": have.join(","), [SYNC_HAVE_REVS_HEADER]: haveRevs },
			}),
			context: { user: { id: userId } },
		});
		const byBody = await pullHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync/pull?sessionTombstonesSince=0", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...APP_3_0 },
				body: JSON.stringify({ have, haveRevs }),
			}),
			context: { user: { id: userId } },
		});
		expect(byBody.status).toBe(200);
		const strip = ({ serverTime: _t, deletedSessionIdsAsOf: _a, ...rest }: SyncResponse) => rest;
		return {
			header: strip((await byHeader.json()) as SyncResponse),
			body: strip((await byBody.json()) as SyncResponse),
		};
	}

	test("a pull with its have-lists in the body answers as the header pull does", async () => {
		await push({
			books: [
				book(KEPT, {
					content: "one two inserted three four five",
					fileSize: 32,
					wordCount: 6,
					contentRev: 2,
					revisionMap: {
						fromRev: 1,
						runs: [
							{ from: 0, to: 0, length: 2 },
							{ from: 2, to: 3, length: 3 },
						],
					},
					updatedAt: 2_000,
				}),
			],
			highlights: allHighlights,
		});
		const held = await pullBothWays([KEPT, LEFT_OUT], "");
		expect(held.body).toEqual(held.header);
		const current = await pullBothWays([KEPT, LEFT_OUT], `${KEPT}@2`);
		expect(current.body).toEqual(current.header);
		expect(current.body.books.every((b) => b.content === undefined)).toBe(true);
		// The stated revision is read from the body: the copy held at revision 1 is caught up.
		expect(held.body).not.toEqual(current.body);
	});

	test("a pull body that is no have-list is refused", async () => {
		const res = await pullHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync/pull", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...APP_3_0 },
				body: JSON.stringify({ have: "not-a-list" }),
			}),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(400);
	});
});
