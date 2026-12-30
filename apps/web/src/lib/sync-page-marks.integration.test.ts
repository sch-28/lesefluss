// @vitest-environment node
//
// Page marks through /api/sync/page-marks, against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	CLIENT_SYNC_CAPABILITIES,
	formatSyncCapabilities,
	PAGE_BOOKS_CAPABILITY,
	PAGE_MARKS_MAX_PER_PAGE,
	pageMarkBytes,
	pageMarkTombstone,
	SYNC_CAPABILITIES_HEADER,
	type SyncPageMark,
	type SyncPageMarksPage,
	type SyncPageMarksPushAnswer,
} from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBooks, syncPageMarks } from "~/db/schema";
import { Route as PageMarksRoute } from "~/routes/api/sync/page-marks";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const handlers = (PageMarksRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const CAPABLE = formatSyncCapabilities();
const BOOK = "deadbeef";

describe.skipIf(!hasDb)("page marks sync (integration)", () => {
	const userId = `test-page-marks-${randomUUID().slice(0, 8)}`;

	beforeAll(async () => {
		await db.insert(user).values({ id: userId, name: "Marks", email: `${userId}@example.test` });
	});

	beforeEach(async () => {
		await db.delete(syncPageMarks).where(eq(syncPageMarks.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await seedBook(BOOK);
	});

	afterAll(async () => {
		await db.delete(syncPageMarks).where(eq(syncPageMarks.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await db.delete(user).where(eq(user.id, userId));
	});

	async function seedBook(bookId: string, overrides: Partial<typeof syncBooks.$inferInsert> = {}) {
		await db.insert(syncBooks).values({
			userId,
			bookId,
			originUserId: userId,
			originBookId: bookId,
			title: "Pages",
			positionUnit: "page",
			updatedAt: new Date(1_000),
			...overrides,
		});
	}

	function mark(overrides: Partial<SyncPageMark> = {}): SyncPageMark {
		return {
			markId: "aaaaaaaaaaaaaaaa",
			bookId: BOOK,
			page: 2,
			kind: "pen",
			color: "yellow",
			width: "medium",
			geom: { pts: [10, 20, 30, 40] },
			text: null,
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
			...overrides,
		} as SyncPageMark;
	}

	const id = (n: number) => n.toString(16).padStart(16, "0");

	async function push(
		marks: unknown[],
		capabilities = CAPABLE,
	): Promise<{ status: number; answer: SyncPageMarksPushAnswer | null }> {
		const res = await handlers.POST({
			request: new Request("https://lesefluss.test/api/sync/page-marks", {
				method: "POST",
				headers: { "Content-Type": "application/json", [SYNC_CAPABILITIES_HEADER]: capabilities },
				body: JSON.stringify({ marks }),
			}),
			context: { user: { id: userId } },
		});
		return { status: res.status, answer: res.ok ? await res.json() : null };
	}

	async function page(query = "", capabilities = CAPABLE): Promise<SyncPageMarksPage> {
		const res = await handlers.GET({
			request: new Request(`https://lesefluss.test/api/sync/page-marks${query}`, {
				headers: { [SYNC_CAPABILITIES_HEADER]: capabilities },
			}),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(200);
		return res.json();
	}

	async function pullAll(): Promise<SyncPageMark[]> {
		const all: SyncPageMark[] = [];
		let after: string | undefined;
		do {
			const got = await page(after ? `?after=${after}` : "");
			all.push(...got.marks);
			after = got.next;
		} while (after);
		return all.sort((a, b) => a.markId.localeCompare(b.markId));
	}

	async function seedMarks(count: number, overrides: Partial<typeof syncPageMarks.$inferInsert>) {
		const rows = Array.from({ length: count }, (_, i) => ({
			userId,
			markId: id(i + 1),
			bookId: BOOK,
			page: Math.floor(i / 500),
			kind: "rect" as const,
			color: "blue" as const,
			width: "thin" as const,
			geom: { x1: 1, y1: 2, x2: 3, y2: 4 },
			text: null,
			bytes: 30,
			deleted: false,
			createdAt: new Date(1_000),
			updatedAt: new Date(1_000),
			changedAt: new Date(5_000),
			...overrides,
		}));
		for (let i = 0; i < rows.length; i += 500) {
			await db.insert(syncPageMarks).values(rows.slice(i, i + 500));
		}
	}

	test("a mark pushed from one device comes to the other with its shape", async () => {
		const note = mark({
			markId: "bbbbbbbbbbbbbbbb",
			kind: "text",
			geom: { x: 5, y: 6, w: 3500 },
			text: "see p. 4",
		});
		expect((await push([mark(), note])).answer).toEqual({ held: [], dropped: 0 });
		expect(await pullAll()).toEqual([mark(), note]);
	});

	test("two devices' new marks are both kept", async () => {
		await push([mark({ markId: id(1) })]);
		await push([mark({ markId: id(2), page: 3 })]);
		expect((await pullAll()).map((m) => m.markId)).toEqual([id(1), id(2)]);
	});

	test("the later change wins and an older one is ignored", async () => {
		await push([mark({ color: "green", updatedAt: 3_000 })]);
		await push([mark({ color: "pink", updatedAt: 2_000 })]);
		expect((await pullAll())[0]?.color).toBe("green");
		await push([mark({ color: "blue", updatedAt: 4_000 })]);
		expect((await pullAll())[0]?.color).toBe("blue");
	});

	test("black, red and a colour this server does not know are kept as sent (LESE-439.2)", async () => {
		const sent = ["black", "red", "teal"].map((color, i) => mark({ markId: id(i + 1), color }));
		expect((await push(sent)).answer).toEqual({ held: [], dropped: 0 });
		expect(await pullAll()).toEqual(sent);
	});

	test("a deleted mark stays deleted, however new the edit that follows", async () => {
		await push([mark()]);
		await push([mark({ deleted: true, updatedAt: 2_000 })]);
		await push([mark({ color: "pink", updatedAt: 9_000 })]);
		expect(await pullAll()).toEqual([pageMarkTombstone(mark({ updatedAt: 2_000 }))]);
	});

	test("a tombstone is kept without the mark's shape or words, and one never stored is not kept", async () => {
		const note = mark({ kind: "text", geom: { x: 5, y: 6, w: 3500 }, text: "x".repeat(500) });
		await push([note]);
		await push([
			{ ...note, deleted: true, updatedAt: 2_000 },
			mark({ markId: id(9), deleted: true }),
		]);
		const [kept] = await db.select().from(syncPageMarks).where(eq(syncPageMarks.userId, userId));
		expect(kept).toMatchObject({ markId: note.markId, deleted: true, text: "-", bytes: 0 });
		expect(await pullAll()).toEqual([pageMarkTombstone({ ...note, updatedAt: 2_000 })]);
	});

	test("a note Postgres cannot store is dropped, not failing the push", async () => {
		const nul = mark({ markId: id(2), kind: "text", geom: { x: 1, y: 1, w: 9 }, text: "a\u0000b" });
		const lone = mark({ markId: id(3), kind: "text", geom: { x: 1, y: 1, w: 9 }, text: "a\ud800" });
		const { status, answer } = await push([mark({ markId: id(1) }), nul, lone]);
		expect(status).toBe(200);
		expect(answer).toEqual({ held: [], dropped: 2 });
		expect((await pullAll()).map((m) => m.markId)).toEqual([id(1)]);
	});

	test("a malformed or oversized mark is dropped and the rest are stored", async () => {
		const tooLong = mark({ markId: id(2), geom: { pts: Array(4002).fill(1) } });
		const offPage = mark({ markId: id(3), geom: { pts: [1, 2, 10_001, 4] } });
		const badNote = mark({ markId: id(4), kind: "text", geom: { x: 1, y: 1, w: 9 }, text: "" });
		const { answer } = await push([
			mark({ markId: id(1) }),
			tooLong,
			offPage,
			badNote,
			{ markId: "<script>" },
			"junk",
		]);
		expect(answer).toEqual({ held: [], dropped: 5 });
		expect((await pullAll()).map((m) => m.markId)).toEqual([id(1)]);
	});

	test("a push of an unreadable body or of too many rows is refused whole", async () => {
		expect((await push(Array(1001).fill(mark()))).status).toBe(400);
		const res = await handlers.POST({
			request: new Request("https://lesefluss.test/api/sync/page-marks", {
				method: "POST",
				headers: { [SYNC_CAPABILITIES_HEADER]: CAPABLE },
				body: "{",
			}),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(400);
	});

	test("a body past the cap is refused before it is read", async () => {
		const res = await handlers.POST({
			request: new Request("https://lesefluss.test/api/sync/page-marks", {
				method: "POST",
				headers: { [SYNC_CAPABILITIES_HEADER]: CAPABLE },
				body: "x".repeat(6_000_000),
			}),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(413);
	});

	test("a client without page marks, or without page books, is turned away", async () => {
		const withoutMarks = CLIENT_SYNC_CAPABILITIES.filter((c) => c !== "page-marks:v1").join(",");
		const withoutPages = CLIENT_SYNC_CAPABILITIES.filter((c) => c !== PAGE_BOOKS_CAPABILITY).join(
			",",
		);
		for (const caps of [withoutMarks, withoutPages, ""]) {
			expect((await push([mark()], caps)).status).toBe(400);
			const res = await handlers.GET({
				request: new Request("https://lesefluss.test/api/sync/page-marks", {
					headers: { [SYNC_CAPABILITIES_HEADER]: caps },
				}),
				context: { user: { id: userId } },
			});
			expect(res.status).toBe(400);
		}
		expect(await pullAll()).toEqual([]);
	});

	test("a mark of a book the account lacks is held, of a deleted or withheld book dropped", async () => {
		await seedBook("0000dead", { deleted: true });
		await seedBook("0000beef", { tokenizerVersion: 99 });
		const { answer } = await push([
			mark({ markId: id(1), bookId: "12345678" }),
			mark({ markId: id(2), bookId: "0000dead" }),
			mark({ markId: id(3), bookId: "0000beef" }),
		]);
		expect(answer).toEqual({ held: [id(1)], dropped: 2 });
		expect(await pullAll()).toEqual([]);
	});

	test("another account's marks never reach this one", async () => {
		const other = `${userId}-other`;
		await db.insert(syncPageMarks).values({
			userId: other,
			markId: id(7),
			bookId: BOOK,
			page: 0,
			kind: "pen",
			color: "yellow",
			width: "thin",
			geom: { pts: [1, 2] },
			bytes: 10,
			createdAt: new Date(1_000),
			updatedAt: new Date(1_000),
			changedAt: new Date(1_000),
		});
		try {
			expect(await pullAll()).toEqual([]);
			await push([mark({ markId: id(7), color: "pink", updatedAt: 2_000 })]);
			const [theirs] = await db.select().from(syncPageMarks).where(eq(syncPageMarks.userId, other));
			expect(theirs?.color).toBe("yellow");
		} finally {
			await db.delete(syncPageMarks).where(eq(syncPageMarks.userId, other));
		}
	});

	test("a page past its limit drops the new mark; an erase in the same push makes room", async () => {
		await seedMarks(PAGE_MARKS_MAX_PER_PAGE, { page: 2 });
		const extra = mark({ markId: "f000000000000001" });
		expect((await push([extra])).answer).toEqual({ held: [], dropped: 1 });
		const erased = mark({
			markId: id(1),
			kind: "rect",
			geom: { x1: 1, y1: 2, x2: 3, y2: 4 },
			color: "blue",
			width: "thin",
			deleted: true,
			updatedAt: 2_000,
		});
		expect((await push([extra, erased])).answer).toEqual({ held: [], dropped: 0 });
	});

	test("a book past its weight limit drops the new mark", async () => {
		await seedMarks(2, { page: 0, bytes: 1_999_990 });
		const small = mark({ markId: "f000000000000001" });
		expect(pageMarkBytes(small)).toBeGreaterThan(20);
		expect((await push([small])).answer).toEqual({ held: [], dropped: 1 });
	});

	test("a pull since a watermark sends only what changed after it, less a margin", async () => {
		const now = Date.now();
		await seedMarks(1, { changedAt: new Date(now - 60 * 60_000) });
		await seedMarks(1, { markId: id(2), changedAt: new Date(now - 60_000) });
		const got = await page(`?since=${now}`);
		expect(got.marks.map((m) => m.markId)).toEqual([id(2)]);
		expect(got.asOf).toBeGreaterThanOrEqual(now);
		expect(got.next).toBeUndefined();
	});

	test("a large account's marks come in pages that end", async () => {
		await seedMarks(1_005, {});
		const first = await page();
		expect(first.marks).toHaveLength(1_000);
		expect(first.next).toBeDefined();
		const second = await page(`?after=${first.next}`);
		expect(second.marks).toHaveLength(5);
		expect(second.next).toBeUndefined();
		expect(new Set([...first.marks, ...second.marks].map((m) => m.markId)).size).toBe(1_005);
	});

	test("a page stops at its weight, one heavy mark still going through", async () => {
		await seedMarks(3, { bytes: 1_500_000 });
		const sizes: number[] = [];
		let after: string | undefined;
		do {
			const got = await page(after ? `?after=${after}` : "");
			sizes.push(got.marks.length);
			after = got.next;
		} while (after);
		expect(sizes).toEqual([1, 1, 1]);
	});

	test("a watermark or cursor past what a date holds is ignored or refused, not a server error", async () => {
		await push([mark()]);
		expect((await page("?since=9000000000000000")).marks).toHaveLength(1);
		expect((await page("?since=253402300800000")).marks).toHaveLength(1);
		const { status, answer } = await push([
			mark({ markId: id(2), updatedAt: 253_402_300_800_000 }),
		]);
		expect(status).toBe(200);
		expect(answer).toEqual({ held: [], dropped: 1 });
		const res = await handlers.GET({
			request: new Request(
				`https://lesefluss.test/api/sync/page-marks?after=9000000000000000:${id(1)}`,
				{ headers: { [SYNC_CAPABILITIES_HEADER]: CAPABLE } },
			),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(400);
	});

	test("a malformed cursor is refused", async () => {
		const res = await handlers.GET({
			request: new Request("https://lesefluss.test/api/sync/page-marks?after=1;drop", {
				headers: { [SYNC_CAPABILITIES_HEADER]: CAPABLE },
			}),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(400);
	});
});
