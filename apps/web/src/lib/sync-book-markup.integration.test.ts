// @vitest-environment node
//
// Book markup (format v1) through sync, share copies and quota against a real
// Postgres database. Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	parseBookMarkup,
	type SyncBook,
	type SyncPayload,
	type SyncResponse,
	type SyncSeries,
	serializeBookMarkup,
	type TextOffset,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBookCopy, syncBookRevisions, syncBooks } from "~/db/schema";
import { tombstoneBook } from "~/lib/moderation/takedown";
import { copyBookForUser } from "~/lib/social/copy-book";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const FORMAT = { "X-Sync-Capabilities": "book-format:v1" };
const REVS_FORMAT = { "X-Sync-Capabilities": "book-revisions,book-format:v1" };
const BOOK = "dddd0004";
const TEXT = "Hello world";
const IDENTITY_MAP = { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] };

const o = (n: number) => n as TextOffset;

function markup(overrides: Partial<BookMarkup> = {}): BookMarkup {
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: [{ kind: "paragraph", start: o(0), end: o(11) }],
		marks: [
			{ type: "em", start: o(0), end: o(5) },
			{ type: "link", start: o(6), end: o(11), href: "https://example.test/world" },
		],
		headings: [],
		chapters: [{ title: "One", start: o(0) }],
		imageAnchors: [],
		pageBreaks: [],
		...overrides,
	};
}

const STYLED = markup({ marks: [{ type: "strong", start: o(0), end: o(11) }] });
const REBUILT_CONTENTS = JSON.stringify([
	{ title: "One", startByte: 0 },
	{ title: "Two", startByte: 6 },
]);

describe.skipIf(!hasDb)("book markup sync (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const userId = `test-markup-a-${run}`;
	const friend = `test-markup-b-${run}`;
	const all = [userId, friend];

	async function wipe() {
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
	});

	beforeEach(wipe);

	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(inArray(user.id, all));
	});

	async function push(
		books: SyncBook[],
		headers: Record<string, string> = {},
		as = userId,
		series: SyncSeries[] = [],
	) {
		const payload: SyncPayload = {
			books,
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series,
			readingSessions: [],
		};
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...headers },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return res.text();
	}

	async function pullRaw(headers: Record<string, string> = {}, as = userId): Promise<string> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return res.text();
	}

	async function pull(headers: Record<string, string> = {}, as = userId): Promise<SyncResponse> {
		return JSON.parse(await pullRaw(headers, as)) as SyncResponse;
	}

	function book(overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: BOOK,
			title: "Markup book",
			author: null,
			fileSize: 11,
			wordCount: 2,
			wordPosition: 0,
			content: TEXT,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000,
			...overrides,
		};
	}

	async function storedMarkup(as = userId, bookId = BOOK) {
		const [row] = await db
			.select({ markup: syncBooks.markup })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, as), eq(syncBooks.bookId, bookId)));
		return row;
	}

	const markupOf = (res: SyncResponse, bookId = BOOK) =>
		res.books.find((b) => b.bookId === bookId)?.markup;

	describe("a client without book-format:v1 (2.2)", () => {
		test("gets the same pull with markup stored as without it", async () => {
			await push([book()]);
			const before = await pull();

			await db
				.update(syncBooks)
				.set({ markup: markup() })
				.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, BOOK)));
			const raw = await pullRaw();
			const after = JSON.parse(raw) as SyncResponse;

			expect(raw).not.toContain('"markup"');
			const quota = after.contentQuota?.usedBytes ?? 0;
			expect(quota).toBeGreaterThan(before.contentQuota?.usedBytes ?? 0);
			const strip = (r: SyncResponse) => ({ ...r, serverTime: 0, contentQuota: undefined });
			expect(JSON.stringify(strip(after))).toBe(JSON.stringify(strip(before)));
		});

		test("has a markup field it sends ignored, and its re-upload keeps the stored markup", async () => {
			const other = "dddd0005";
			const legacy = await push([book({ bookId: other, markup: serializeBookMarkup(markup()) })]);
			expect(legacy).not.toContain('"markup"');
			expect((await storedMarkup(userId, other))?.markup).toBeNull();

			await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
			await push([book({ updatedAt: 2_000 })]);
			await push([book({ content: undefined, wordPosition: 1, updatedAt: 3_000 })]);
			expect((await storedMarkup())?.markup).toEqual(markup());
		});

		test("drops the stored markup with a text it replaces", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
			await push([book({ content: "Hello, world", fileSize: 12, updatedAt: 2_000 })]);
			expect(await storedMarkup()).toEqual({ markup: null });
		});
	});

	test("a client with book-revisions only drops the stored markup with a newer revision", async () => {
		await push([book({ markup: serializeBookMarkup(markup()) })], REVS_FORMAT);
		await push([book({ contentRev: 2, revisionMap: IDENTITY_MAP, updatedAt: 2_000 })], {
			"X-Sync-Capabilities": "book-revisions",
		});
		expect(await storedMarkup()).toEqual({ markup: null });
	});

	test("a deleted or taken-down book keeps no markup", async () => {
		await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
		await push([book({ deleted: true, updatedAt: 2_000 })], FORMAT);
		expect((await storedMarkup())?.markup).toBeNull();

		const other = "dddd0006";
		await push([book({ bookId: other, markup: serializeBookMarkup(markup()) })], FORMAT);
		await db.transaction((tx) => tombstoneBook(tx, userId, other, new Date()));
		expect((await storedMarkup(userId, other))?.markup).toBeNull();
	});

	describe("a client with book-format:v1", () => {
		test("round-trips the markup with the content", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
			expect(await storedMarkup()).toEqual({ markup: markup() });

			const fresh = await pull(FORMAT);
			expect(fresh.books[0]?.content).toBe(TEXT);
			expect(parseBookMarkup(markupOf(fresh) ?? "", TEXT)).toEqual(markup());

			const holder = await pull({ ...FORMAT, "X-Sync-Have": BOOK });
			expect(holder.books[0]?.content).toBeUndefined();
			expect(markupOf(holder)).toBeUndefined();
		});

		test("never changes the markup at the same revision and text", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
			await push([book({ markup: serializeBookMarkup(STYLED), updatedAt: 2_000 })], FORMAT);
			expect((await storedMarkup())?.markup).toEqual(markup());

			const bare = "dddd0007";
			await push([book({ bookId: bare })]);
			await push(
				[book({ bookId: bare, markup: serializeBookMarkup(markup()), updatedAt: 2_000 })],
				FORMAT,
			);
			expect((await storedMarkup(userId, bare))?.markup).toBeNull();
		});

		test("replaces the markup with a replaced text at the same revision", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
			const replaced = markup({ blocks: [{ kind: "quote", start: o(0), end: o(12) }], marks: [] });
			await push(
				[
					book({
						content: "Hello, world",
						fileSize: 12,
						markup: serializeBookMarkup(replaced),
						updatedAt: 2_000,
					}),
				],
				FORMAT,
			);
			expect((await storedMarkup())?.markup).toEqual(replaced);
		});

		test("drops markup that fails the check and keeps the book's text", async () => {
			const evil = markup({
				marks: [{ type: "link", start: o(0), end: o(5), href: "javascript:alert(1)" }],
			});
			await push([book({ markup: serializeBookMarkup(evil) })], FORMAT);
			const row = await storedMarkup();
			expect(row?.markup).toBeNull();
			const fresh = await pull(FORMAT);
			expect(fresh.books[0]?.content).toBe(TEXT);
			expect(markupOf(fresh)).toBeUndefined();

			await push([book({ markup: "{not json", updatedAt: 2_000 })], FORMAT);
			await push(
				[
					book({
						markup: serializeBookMarkup(
							markup({ blocks: [{ kind: "paragraph", start: o(0), end: o(99) }] }),
						),
						updatedAt: 3_000,
					}),
				],
				FORMAT,
			);
			expect((await storedMarkup())?.markup).toBeNull();
		});

		test("stores fields the server does not know only as the check leaves them", async () => {
			const raw = JSON.stringify({
				...markup(),
				blocks: [{ kind: "hologram", start: 0, end: 11, glow: "<script>" }],
				extra: "x",
			});
			await push([book({ markup: raw })], FORMAT);
			expect((await storedMarkup())?.markup).toEqual(
				markup({ blocks: [{ kind: "hologram", start: o(0), end: o(11) } as never] }),
			);
		});

		test("gets an identity revision's markup alone when it holds the text at an older revision", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], REVS_FORMAT);
			await push(
				[
					book({
						contentRev: 2,
						revisionMap: IDENTITY_MAP,
						markup: serializeBookMarkup(STYLED),
						chapters: REBUILT_CONTENTS,
						updatedAt: 2_000,
					}),
				],
				REVS_FORMAT,
			);
			expect((await storedMarkup())?.markup).toEqual(STYLED);

			const atRev1 = await pull({ ...REVS_FORMAT, "X-Sync-Have": BOOK });
			expect(atRev1.books[0]).toMatchObject({ contentRev: 2, textRev: 1 });
			expect(atRev1.books[0]?.content).toBeUndefined();
			expect(parseBookMarkup(markupOf(atRev1) ?? "", TEXT)).toEqual(STYLED);
			expect(atRev1.books[0]?.chapters).toBe(REBUILT_CONTENTS);

			const atRev2 = await pull({
				...REVS_FORMAT,
				"X-Sync-Have": BOOK,
				"X-Sync-Have-Revs": `${BOOK}@2`,
			});
			expect(markupOf(atRev2)).toBeUndefined();
			expect(atRev2.books[0]?.chapters).toBeUndefined();

			// A 2.2 client keeps the book and gets nothing of the markup.
			const legacy = await pullRaw();
			expect(legacy).not.toContain('"markup"');
			expect((JSON.parse(legacy) as SyncResponse).books).toHaveLength(1);
		});

		test("never keeps markup on a series chapter", async () => {
			const serial: SyncSeries = {
				seriesId: "5e5e5e5e",
				title: "A serial",
				author: null,
				description: null,
				sourceUrl: "https://example.test/serial",
				tocUrl: "https://example.test/serial/toc",
				provider: "rss",
				lastCheckedAt: null,
				createdAt: 1_000,
				deleted: false,
				updatedAt: 1_000,
			};
			const chapter = book({
				seriesId: serial.seriesId,
				chapterIndex: 0,
				markup: serializeBookMarkup(markup()),
			});
			await push([chapter], FORMAT, userId, [serial]);
			expect(await storedMarkup()).toEqual({ markup: null });
		});
	});

	describe("share copies", () => {
		async function shareToFriend() {
			const copy = await db.transaction((tx) =>
				copyBookForUser(tx, {
					sourceUserId: userId,
					sourceBookId: BOOK,
					recipientId: friend,
					via: "share",
				}),
			);
			expect(copy.created).toBe(true);
			return copy.bookId;
		}

		test("carry the markup to the recipient", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], FORMAT);
			const copyId = await shareToFriend();
			expect((await storedMarkup(friend, copyId))?.markup).toEqual(markup());

			const friendPull = await pull(FORMAT, friend);
			expect(parseBookMarkup(markupOf(friendPull, copyId) ?? "", TEXT)).toEqual(markup());
			expect(await pullRaw({}, friend)).not.toContain('"markup"');
		});

		test("keep only the images the owner's book places when the holder pushes forged anchors", async () => {
			const placed = "a".repeat(64);
			const unplaced = "b".repeat(64);
			const anchorsOf = (...images: string[]) =>
				markup({ imageAnchors: images.map((image) => ({ at: o(0), image })) });
			await push([book({ markup: serializeBookMarkup(anchorsOf(placed)) })], REVS_FORMAT);
			const copyId = await shareToFriend();
			await push(
				[
					book({
						contentRev: 2,
						revisionMap: IDENTITY_MAP,
						markup: serializeBookMarkup(anchorsOf(placed)),
						updatedAt: 2_000,
					}),
				],
				REVS_FORMAT,
			);
			const forged = book({
				bookId: copyId,
				contentRev: 2,
				markup: serializeBookMarkup(anchorsOf(placed, unplaced)),
				updatedAt: 3_000,
			});
			await push([forged], REVS_FORMAT, friend);
			expect((await storedMarkup(friend, copyId))?.markup).toEqual(anchorsOf(placed));

			// Recreated after Clear cloud data: the copy record still names the origin.
			await db
				.delete(syncBooks)
				.where(and(eq(syncBooks.userId, friend), eq(syncBooks.bookId, copyId)));
			await push([{ ...forged, updatedAt: 4_000 }], REVS_FORMAT, friend);
			expect((await storedMarkup(friend, copyId))?.markup).toEqual(anchorsOf(placed));
		});

		test("follow the owner's identity revision with its markup", async () => {
			await push([book({ markup: serializeBookMarkup(markup()) })], REVS_FORMAT);
			const copyId = await shareToFriend();
			await push(
				[
					book({
						contentRev: 2,
						revisionMap: IDENTITY_MAP,
						markup: serializeBookMarkup(STYLED),
						updatedAt: 2_000,
					}),
				],
				REVS_FORMAT,
			);
			const caughtUp = await pull({ ...REVS_FORMAT, "X-Sync-Have": copyId }, friend);
			expect((await storedMarkup(friend, copyId))?.markup).toEqual(STYLED);
			expect(parseBookMarkup(markupOf(caughtUp, copyId) ?? "", TEXT)).toEqual(STYLED);
		});
	});
});
