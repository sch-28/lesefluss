// @vitest-environment node
//
// LESE-262.29: page books through the real sync route against Postgres.
// Skipped when DATABASE_URL is unset; `bash scripts/integration-pg.sh` provides one.
import { randomUUID } from "node:crypto";
import type { SyncBook, SyncPayload, SyncResponse } from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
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
const APP_WITHOUT_PAGES = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1" };
const ID = "ab262290";
const SHA = "a".repeat(64);

describe.skipIf(!hasDb)("page books through sync (integration)", () => {
	const userId = `test-pagebook-${randomUUID().slice(0, 8)}`;

	const wipe = () => db.delete(syncBooks).where(eq(syncBooks.userId, userId));

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Pages", email: `${userId}@example.test` });
	});
	beforeEach(wipe);
	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(eq(user.id, userId));
	});

	async function push(
		books: unknown[],
		headers: Record<string, string> = APP,
		asUser: string = userId,
	) {
		const payload = {
			books,
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		} as unknown as SyncPayload;
		return syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...headers },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: asUser } },
		});
	}

	async function pull(headers: Record<string, string> = APP): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	const pageBook = (overrides: Partial<SyncBook> = {}): SyncBook => ({
		bookId: ID,
		title: "Comic",
		author: null,
		fileSize: 0,
		wordCount: 200_000,
		wordPosition: 12_400,
		content: "",
		coverImage: "data:image/png;base64,AAAA",
		chapterStatus: "fetched",
		deleted: false,
		positionUnit: "page",
		sourceSha256: SHA,
		originalFormat: "cbz",
		pageOptions: { direction: "rtl", coverAlone: true },
		pageOptionsUpdatedAt: 1_000,
		updatedAt: 1_000,
		metadataUpdatedAt: 1_000,
		...overrides,
	});

	const stored = async () =>
		(await db.select().from(syncBooks).where(eq(syncBooks.userId, userId)))[0];

	test("round trip: another device gets the same cover, page progress and finished state", async () => {
		expect((await push([pageBook({ wordPosition: 199_500, finishedAt: 1_000 })])).ok).toBe(true);
		const [book] = (await pull()).books;
		expect(book).toMatchObject({
			bookId: ID,
			positionUnit: "page",
			wordPosition: 199_500,
			wordCount: 200_000,
			sourceSha256: SHA,
			originalFormat: "cbz",
			pageOptions: { direction: "rtl", coverAlone: true },
			pageOptionsUpdatedAt: 1_000,
			finishedAt: 1_000,
			coverImage: "data:image/png;base64,AAAA",
		});
	});

	test("a client without page books is never sent one", async () => {
		await push([pageBook()]);
		expect((await pull(APP_WITHOUT_PAGES)).books.map((b) => b.bookId)).not.toContain(ID);
		expect((await pull({})).books.map((b) => b.bookId)).not.toContain(ID);
	});

	test("a newer original format reaches only a client that reads it, and an older push keeps it", async () => {
		const APP_V2 = { "X-Sync-Capabilities": `${APP["X-Sync-Capabilities"]},original-formats:v2` };
		expect((await push([pageBook({ originalFormat: "fbz" })], APP_V2)).ok).toBe(true);
		expect((await pull(APP_V2)).books[0]?.originalFormat).toBe("fbz");
		expect((await pull()).books[0]?.originalFormat).toBeNull();
		await push([pageBook({ originalFormat: undefined, updatedAt: 2_000 })]);
		expect((await stored())?.originalFormat).toBe("fbz");
	});

	test("the later turn wins and a direction change from the device behind on position is kept", async () => {
		await push([pageBook({ wordPosition: 40_200, updatedAt: 2_000 })]);
		await push([
			pageBook({
				wordPosition: 10_000,
				updatedAt: 1_500,
				pageOptions: { direction: "ltr", coverAlone: false },
				pageOptionsUpdatedAt: 1_800,
			}),
		]);
		expect(await stored()).toMatchObject({
			wordPosition: 40_200,
			pageOptions: { direction: "ltr", coverAlone: false },
		});
		await push([pageBook({ wordPosition: 60_000, updatedAt: 3_000, pageOptionsUpdatedAt: 1_000 })]);
		expect(await stored()).toMatchObject({
			wordPosition: 60_000,
			pageOptions: { direction: "ltr", coverAlone: false },
		});
	});

	test("an unknown page option from a newer build is stored and pulled back untouched", async () => {
		const options = { direction: "rtl", coverAlone: true, tilt: 3, mode: "wide", gap: null };
		const res = await push([pageBook({ pageOptions: options as SyncBook["pageOptions"] })]);
		expect(res.ok).toBe(true);
		expect((await stored())?.pageOptions).toEqual(options);
		const [pulledBook] = (await pull()).books;
		expect(pulledBook?.pageOptions).toEqual(options);
	});

	test("a stamp tie on the page options keeps the stored ones", async () => {
		await push([pageBook()]);
		await push([pageBook({ pageOptions: { direction: "ltr", coverAlone: false } })]);
		expect((await stored())?.pageOptions).toEqual({ direction: "rtl", coverAlone: true });
	});

	test("an older client's word entry never moves, recounts or clears a page book", async () => {
		await push([pageBook()]);
		const res = await push(
			[
				{
					bookId: ID,
					title: "Comic",
					author: null,
					fileSize: 0,
					wordCount: 100,
					wordPosition: 90,
					content: "",
					chapterStatus: "fetched",
					deleted: false,
					updatedAt: 9_000,
				},
			],
			{},
		);
		expect(res.ok).toBe(true);
		expect(await stored()).toMatchObject({
			positionUnit: "page",
			wordPosition: 12_400,
			wordCount: 200_000,
			sourceSha256: SHA,
			originalFormat: "cbz",
			pageOptions: { direction: "rtl", coverAlone: true },
		});
	});

	test("a word entry with text never writes the text into a page book", async () => {
		await push([pageBook()]);
		const before = await stored();
		const res = await push(
			[
				{
					bookId: ID,
					title: "Comic",
					author: null,
					fileSize: 11,
					wordCount: 2,
					wordPosition: 1,
					content: "Hello world",
					chapters: JSON.stringify([{ title: "One", startWord: 0 }]),
					chapterStatus: "fetched",
					deleted: false,
					updatedAt: 9_000,
				},
			],
			{},
		);
		expect(res.ok).toBe(true);
		const after = await stored();
		expect(after.positionUnit).toBe("page");
		expect(after.content).toBe(before.content);
		expect(after.chapters).toEqual(before.chapters);
		expect(after.contentRev).toBe(before.contentRev);
		expect(after.coverImage).toBe(before.coverImage);
	});

	test("a page entry never turns a book with text into a page book", async () => {
		await push([
			{
				bookId: ID,
				title: "Novel",
				author: null,
				fileSize: 11,
				wordCount: 2,
				wordPosition: 1,
				content: "Hello world",
				chapterStatus: "fetched",
				deleted: false,
				updatedAt: 1_000,
			},
		]);
		await push([pageBook({ updatedAt: 5_000 })]);
		expect(await stored()).toMatchObject({ positionUnit: "word", wordPosition: 1, wordCount: 2 });
	});

	test("a page entry turns a stored word row without text into a page book, never a serial chapter", async () => {
		const textless = {
			bookId: ID,
			title: "Comic",
			author: null,
			fileSize: 0,
			wordCount: 0,
			wordPosition: 0,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 500,
		};
		await push([textless], APP_WITHOUT_PAGES);
		await push([pageBook({ updatedAt: 5_000 })]);
		expect(await stored()).toMatchObject({
			positionUnit: "page",
			wordPosition: 12_400,
			wordCount: 200_000,
		});

		await wipe();
		await push([{ ...textless, seriesId: "5e262000", chapterIndex: 0 }], APP_WITHOUT_PAGES);
		expect((await push([pageBook({ updatedAt: 5_000 })])).ok).toBe(true);
		expect(await stored()).toMatchObject({ positionUnit: "word", wordPosition: 0 });
	});

	describe("a merged-away copy's tombstone (LESE-282)", () => {
		const KEEP = "ab282001";
		const DROP = "ab282002";
		const otherUser = `test-pagebook-other-${randomUUID().slice(0, 8)}`;
		const keep = (overrides: Partial<SyncBook> = {}) =>
			pageBook({ bookId: KEEP, wordPosition: 3_000, ...overrides });
		const drop = (overrides: Partial<SyncBook> = {}) =>
			pageBook({ bookId: DROP, wordPosition: 64_500, ...overrides });
		const tombstone = (overrides: Partial<SyncBook> = {}) =>
			drop({ deleted: true, mergedInto: KEEP, updatedAt: 2_000, ...overrides });
		const mergedInto = async (bookId = DROP) =>
			(
				await db
					.select({ mergedInto: syncBooks.mergedInto })
					.from(syncBooks)
					.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)))
			)[0]?.mergedInto;
		const pulled = async (headers?: Record<string, string>, bookId = DROP) =>
			(await pull(headers)).books.find((b) => b.bookId === bookId);

		beforeAll(async () => {
			await db
				.insert(user)
				.values({ id: otherUser, name: "Other", email: `${otherUser}@example.test` });
		});
		afterAll(async () => {
			await db.delete(syncBooks).where(eq(syncBooks.userId, otherUser));
			await db.delete(user).where(eq(user.id, otherUser));
		});

		test("C9v: names the kept book, and a device that takes page books is told", async () => {
			await push([keep(), drop()]);
			expect((await push([tombstone()])).ok).toBe(true);
			expect(await mergedInto()).toBe(KEEP);
			expect(await pulled()).toMatchObject({ deleted: true, mergedInto: KEEP });
			expect(Object.keys((await pulled(APP, KEEP)) ?? {})).not.toContain("mergedInto");
		});

		test("C9w: an older client is never told, a word book's entry is as before", async () => {
			await push([keep(), drop()]);
			await push([tombstone()]);
			for (const headers of [APP_WITHOUT_PAGES, {}]) {
				const entry = await pulled(headers);
				expect(entry).toBeDefined();
				expect(Object.keys(entry ?? {})).not.toContain("mergedInto");
			}

			const word = {
				bookId: ID,
				title: "Novel",
				author: null,
				fileSize: 11,
				wordCount: 2,
				wordPosition: 1,
				content: "Hello world",
				chapterStatus: "fetched",
				deleted: false,
				updatedAt: 1_000,
			};
			const deletedWord = async (extra: object) => {
				await push([word]);
				await push([{ ...word, ...extra, deleted: true, updatedAt: 2_000 }]);
				const entry = await pulled(APP, ID);
				await db
					.delete(syncBooks)
					.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, ID)));
				return entry;
			};
			const plain = await deletedWord({});
			expect(plain).toBeDefined();
			expect(await deletedWord({ mergedInto: KEEP })).toEqual(plain);
			expect(Object.keys(plain ?? {})).not.toContain("mergedInto");
		});

		test.each([
			["a plain delete", keep(), [tombstone({ mergedInto: undefined })]],
			["a book of another file", keep({ sourceSha256: "b".repeat(64) }), [tombstone()]],
			["a book of another page count", keep({ wordCount: 300_000 }), [tombstone()]],
			["a word book of the same file", keep({ positionUnit: "word" }), [tombstone()]],
			["a deleted book", keep(), [keep({ deleted: true, updatedAt: 1_500 }), tombstone()]],
			["itself", keep(), [tombstone({ mergedInto: DROP })]],
			["a book the account lacks", keep(), [tombstone({ mergedInto: "ab282fff" })]],
		])("C9w: names no book for %s", async (_name, kept, pushed) => {
			await push([kept, drop()]);
			expect((await push(pushed)).ok).toBe(true);
			expect((await pulled())?.deleted).toBe(true);
			expect(await mergedInto()).toBeNull();
			expect(Object.keys((await pulled()) ?? {})).not.toContain("mergedInto");
		});

		test("C9w: names no book of another account, even one of the same file", async () => {
			await push([pageBook({ bookId: "ab282abc" })], APP, otherUser);
			await push([drop()]);
			await push([tombstone({ mergedInto: "ab282abc" })]);
			expect(await mergedInto()).toBeNull();
		});

		test("C9w: a book deleted before is never marked by a later push", async () => {
			await push([keep(), drop()]);
			await push([drop({ deleted: true, updatedAt: 1_500 })]);
			await push([tombstone()]);
			expect(await mergedInto()).toBeNull();
		});

		test("C9w: a later push never moves the mark", async () => {
			const other = "ab282003";
			await push([keep(), drop(), pageBook({ bookId: other })]);
			await push([tombstone()]);
			await push([tombstone({ mergedInto: other, updatedAt: 3_000 })]);
			expect(await mergedInto()).toBe(KEEP);
		});

		test("C9w: late reading pushed for the copy never moves the kept book", async () => {
			await push([keep(), drop()]);
			await push([tombstone()]);
			await push([drop({ wordPosition: 90_000, updatedAt: 5_000 })]);
			expect((await pulled(APP, KEEP))?.wordPosition).toBe(3_000);
			expect(await pulled()).toMatchObject({ deleted: true, mergedInto: KEEP });
		});
	});

	test.each([
		["an unknown unit", { positionUnit: "chapter" }],
		["an unknown direction", { pageOptions: { direction: "up", coverAlone: true } }],
		[
			"an unknown page option that is not a scalar",
			{ pageOptions: { direction: "rtl", coverAlone: true, tilt: { deg: 3 } } },
		],
		[
			"page options past the size cap",
			{
				pageOptions: {
					direction: "rtl",
					coverAlone: true,
					...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, "x".repeat(64)])),
				},
			},
		],
		[
			"a prototype key in the page options",
			{ pageOptions: JSON.parse('{"direction":"rtl","coverAlone":true,"__proto__":{"x":1}}') },
		],
		["a malformed fingerprint", { sourceSha256: "not-a-hash" }],
		["an unknown format", { originalFormat: "exe" }],
		["a page count that is not whole pages", { wordCount: 1_500 }],
		["a position past the last page", { wordPosition: 300_000 }],
		["page text", { content: "smuggled words" }],
	])("refuses %s and stores nothing", async (_name, overrides) => {
		const res = await push([pageBook(overrides as Partial<SyncBook>)]);
		expect(res.status).toBe(400);
		expect(await stored()).toBeUndefined();
	});
});
