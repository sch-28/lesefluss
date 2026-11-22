// @vitest-environment node
//
// The extension's server article import against a real Postgres database, and
// the same page through the app's URL import. Skipped when DATABASE_URL is
// unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	type DomParserLike,
	importTokenizerVersion,
	runImportPipeline,
} from "@lesefluss/book-import";
import { ARTICLE_HTML } from "@lesefluss/book-import/test-fixtures/article";
import {
	type BookMarkup,
	parseBookMarkup,
	type SyncResponse,
	serializeBookMarkup,
	WordIndex,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { Window } from "happy-dom";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBooks } from "~/db/schema";
import { handleArticleImportRequest } from "~/lib/article-import";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const DEVICE_3_0 = { "X-Sync-Capabilities": "tokenizer:v2,book-format:v1,book-revisions" };
const PAGE_URL = "https://example.com/river";

/** What the app's URL import makes of the page with the labs reader on: its DOM, its importer. */
async function importInApp(html: string) {
	const window = new Window({
		settings: {
			disableCSSFileLoading: true,
			disableJavaScriptFileLoading: true,
			disableIframePageLoading: true,
		},
	});
	try {
		const payload = await runImportPipeline(
			{
				kind: "bytes",
				bytes: new TextEncoder().encode(html).buffer as ArrayBuffer,
				fileName: "example.com.html",
				mimeType: "text/html",
			},
			{
				domParser: () => new window.DOMParser() as unknown as DomParserLike,
				bookFormat: { article: true },
			},
		);
		const tokenizerVersion = importTokenizerVersion(payload);
		return {
			content: payload.content,
			markup: payload.markup ?? null,
			tokenizerVersion,
			wordCount: WordIndex.build(payload.content, tokenizerVersion).wordCount,
		};
	} finally {
		await window.happyDOM.close();
	}
}

const slice = (text: string, r: { start: number; end: number }) => text.slice(r.start, r.end);

describe.skipIf(!hasDb)("article import (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const userId = `test-article-${run}`;

	const wipe = () => db.delete(syncBooks).where(eq(syncBooks.userId, userId));

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Reader", email: `${userId}@example.test` });
	});

	beforeEach(wipe);

	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(inArray(user.id, [userId]));
	});

	async function saveFromExtension({
		html = ARTICLE_HTML,
		articleBookFormat = true,
	}: {
		html?: string;
		articleBookFormat?: boolean;
	} = {}): Promise<string> {
		const res = await handleArticleImportRequest(
			new Request("https://lesefluss.test/api/import/article", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ html, url: PAGE_URL }),
			}),
			userId,
			{ articleBookFormat },
		);
		expect(res.status).toBe(200);
		return ((await res.json()) as { id: string }).id;
	}

	async function storedRow(bookId: string) {
		const [row] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		return row;
	}

	async function pull(headers: Record<string, string> = {}): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	test("the extension and the app make the same book of the same page", async () => {
		const row = await storedRow(await saveFromExtension());
		const app = await importInApp(ARTICLE_HTML);

		expect(row.content).toBe(app.content);
		expect(row.wordCount).toBe(app.wordCount);
		expect(row.tokenizerVersion).toBe(app.tokenizerVersion);
		expect(row.tokenizerVersion).toBe(2);
		expect(row.markup).toEqual(JSON.parse(serializeBookMarkup(app.markup as BookMarkup)));
		expect(row.formatVersion).toBe((app.markup as BookMarkup).formatVersion);
	});

	test("a 3.0 device pulls the saved article with its styling", async () => {
		const bookId = await saveFromExtension();
		const pulled = (await pull(DEVICE_3_0)).books.find((b) => b.bookId === bookId);
		expect(pulled?.tokenizerVersion).toBe(2);
		const text = pulled?.content ?? "";
		const markup = parseBookMarkup(pulled?.markup ?? "", text);
		if (!markup) throw new Error("the pulled article has no markup");
		const of = (type: string) =>
			markup.marks.filter((m) => m.type === type).map((m) => slice(text, m));
		expect(of("em")).toContain("forty kilometres");
		expect(of("strong")).toContain("never safe after dark");
		expect(markup.headings.map((h) => slice(text, h))).toContain("What the ferryman said");
		const kinds = JSON.stringify(markup.blocks);
		expect(kinds).toContain('"kind":"quote"');
		expect(kinds).toContain('"kind":"list"');
	});

	test("with the switch on, a client without tokenizer:v2 never receives the article", async () => {
		const bookId = await saveFromExtension();
		const legacy = await pull();
		expect(legacy.books.map((b) => b.bookId)).not.toContain(bookId);
		expect(legacy.withheldBookIds).toEqual([bookId]);
	});

	test("with the switch off, a 2.2 client receives the legacy importer's v1 article", async () => {
		const bookId = await saveFromExtension({ articleBookFormat: false });
		const row = await storedRow(bookId);
		expect(row).toMatchObject({ tokenizerVersion: 1, markup: null, formatVersion: null });

		const legacy = await pull();
		expect(legacy.withheldBookIds ?? []).toEqual([]);
		const pulled = legacy.books.find((b) => b.bookId === bookId);
		expect(pulled).toMatchObject({ tokenizerVersion: 1, content: row.content });
		expect(pulled?.markup ?? null).toBeNull();
	});

	test("the markup counts in the account's content quota", async () => {
		const before = (await pull(DEVICE_3_0)).contentQuota?.usedBytes ?? 0;
		const bookId = await saveFromExtension();
		const row = await storedRow(bookId);
		const after = (await pull(DEVICE_3_0)).contentQuota?.usedBytes ?? 0;
		expect(after - before).toBeGreaterThan(Buffer.byteLength(row.content ?? ""));
	});
});
