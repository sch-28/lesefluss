import { createHash } from "node:crypto";
import { type DomParserLike, type RawInput, runImportPipeline } from "@lesefluss/book-import";
import { ARTICLE_HTML } from "@lesefluss/book-import/test-fixtures/article";
import {
	type BookMarkup,
	byteRangeToWordRange,
	checkBookMarkup,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import {
	type ArticleImportDeps,
	articleBookFormatFromEnv,
	handleArticleImportRequest,
	handleArticleLookupRequest,
} from "./article-import";
import { ContentQuotaExceededError } from "./content-quota";

function jsonRequest(body: unknown): Request {
	return new Request("https://lesefluss.test/api/import/article", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

function testDeps(overrides: ArticleImportDeps = {}): ArticleImportDeps & {
	insertBook: NonNullable<ArticleImportDeps["insertBook"]>;
} {
	return {
		generateBookId: () => "a1b2c3d4",
		checkLimit: () => ({ ok: true }),
		insertBook: vi.fn(async () => true),
		...overrides,
	};
}

describe("handleArticleImportRequest", () => {
	it("rejects invalid payloads", async () => {
		const res = await handleArticleImportRequest(
			jsonRequest({ html: "<p>Missing URL</p>" }),
			"u1",
			testDeps(),
		);

		expect(res.status).toBe(400);
		await expect(res.json()).resolves.toMatchObject({ error: "Invalid payload" });
	});

	it("does not fall back to URL import when an HTML payload is invalid", async () => {
		const fetchUrl = vi.fn();
		const res = await handleArticleImportRequest(
			jsonRequest({ html: "", url: "https://example.com/read" }),
			"u1",
			testDeps({ fetchUrl }),
		);

		expect(res.status).toBe(400);
		expect(fetchUrl).not.toHaveBeenCalled();
	});

	it("rejects imports with no readable content", async () => {
		const deps = testDeps();
		const res = await handleArticleImportRequest(
			jsonRequest({ html: "<html><body></body></html>", url: "https://example.com/read" }),
			"u1",
			deps,
		);

		expect(res.status).toBe(422);
		await expect(res.json()).resolves.toEqual({ error: "Article has no readable content" });
		expect(deps.insertBook).not.toHaveBeenCalled();
	});

	it("imports rendered HTML into sync_books shape", async () => {
		const deps = testDeps();
		const res = await handleArticleImportRequest(
			jsonRequest({
				html: "<html><head><title>Parsed Title</title></head><body><article><p>Hello article body.</p></article></body></html>",
				url: "https://example.com/read",
				title: "Extension Title",
			}),
			"user-1",
			deps,
		);

		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ id: "a1b2c3d4" });
		expect(deps.insertBook).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "user-1",
				bookId: "a1b2c3d4",
				title: "Extension Title",
				content: "Hello article body.",
				fileSize: 19,
				wordCount: 3,
				source: "url",
				sourceUrl: "https://example.com/read",
				deleted: false,
				chapterStatus: "fetched",
			}),
		);
	});

	it("stores the article as a tokenizer v2 book with its checked markup", async () => {
		const deps = testDeps({ articleBookFormat: true });
		const res = await handleArticleImportRequest(
			jsonRequest({ html: ARTICLE_HTML, url: "https://example.com/river" }),
			"user-1",
			deps,
		);

		expect(res.status).toBe(200);
		const row = vi.mocked(deps.insertBook).mock.calls[0][0];
		expect(row.tokenizerVersion).toBe(2);
		expect(row.wordCount).toBe(WordIndex.build(row.content ?? "", 2).wordCount);
		const markup = row.markup as BookMarkup;
		expect(checkBookMarkup(markup, row.content ?? "").ok).toBe(true);
		const em = markup.marks.find((m) => m.type === "em");
		expect(em && row.content?.slice(em.start, em.end)).toBe("forty kilometres");
	});

	it("stores the article's chapters by word, as the app does", async () => {
		const deps = testDeps({ articleBookFormat: true });
		await handleArticleImportRequest(
			jsonRequest({ html: ARTICLE_HTML, url: "https://example.com/river" }),
			"user-1",
			deps,
		);
		const row = vi.mocked(deps.insertBook).mock.calls[0][0];
		const chapters = JSON.parse(row.chapters ?? "[]") as Record<string, unknown>[];
		const words = WordIndex.build(row.content ?? "", 2);
		const ferryman = chapters.find((c) => c.title === "What the ferryman said");
		expect(ferryman).toBeDefined();
		expect(ferryman).not.toHaveProperty("startByte");
		expect(words.wordAt(wordPos(ferryman?.startWord as number)).word).toBe("What");
	});

	it("writes the legacy importer's book while ARTICLE_BOOK_FORMAT is off", async () => {
		const deps = testDeps({ articleBookFormat: false });
		await handleArticleImportRequest(
			jsonRequest({ html: ARTICLE_HTML, url: "https://example.com/river" }),
			"user-1",
			deps,
		);
		const row = vi.mocked(deps.insertBook).mock.calls[0][0];
		const legacy = await runImportPipeline(
			{
				kind: "bytes",
				bytes: new TextEncoder().encode(ARTICLE_HTML).buffer as ArrayBuffer,
				fileName: "example.com.html",
				mimeType: "text/html",
			},
			{ domParser: () => new LinkedomDOMParser() as unknown as DomParserLike },
		);

		expect(row).toEqual({
			userId: "user-1",
			bookId: "a1b2c3d4",
			originUserId: "user-1",
			originBookId: "a1b2c3d4",
			title: legacy.title,
			author: legacy.author ?? null,
			fileSize: new TextEncoder().encode(legacy.content).length,
			wordCount: legacy.content.match(/\S+/g)?.length,
			content: legacy.content,
			tokenizerVersion: 1,
			coverImage: legacy.coverImage ?? null,
			chapters: legacy.chapters ? JSON.stringify(legacy.chapters) : null,
			linkRanges: JSON.stringify(
				legacy.linkRanges?.map((l) => ({
					href: l.href,
					...byteRangeToWordRange(WordIndex.build(legacy.content, 1), l.startByte, l.endByte),
				})),
			),
			source: "url",
			catalogId: null,
			sourceUrl: "https://example.com/river",
			seriesId: null,
			chapterIndex: null,
			chapterSourceUrl: null,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: expect.any(Date),
		});
		expect(row).not.toHaveProperty("markup");
		expect(
			createHash("sha256")
				.update(JSON.stringify({ ...row, updatedAt: 0 }, Object.keys(row).sort()))
				.digest("hex"),
		).toBe("93a46201742807521c9ca726a7e633593075e8138b8fd78af408f0fc6d806526");
	});

	it("reads ARTICLE_BOOK_FORMAT as on or off, and anything else as off", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(articleBookFormatFromEnv("on")).toBe(true);
		expect(articleBookFormatFromEnv(" off ")).toBe(false);
		expect(articleBookFormatFromEnv(undefined)).toBe(false);
		expect(articleBookFormatFromEnv("")).toBe(false);
		expect(articleBookFormatFromEnv("true")).toBe(false);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it("refuses a page whose parse runs past its time limit", async () => {
		let t = 0;
		const deps = testDeps({ articleBookFormat: true, now: () => (t += 10_000) });
		const res = await handleArticleImportRequest(
			jsonRequest({ html: ARTICLE_HTML, url: "https://example.com/river" }),
			"user-1",
			deps,
		);

		expect(res.status).toBe(422);
		expect(deps.insertBook).not.toHaveBeenCalled();
	});

	it("captures external links as word-offset ranges, dropping in-content anchors", async () => {
		const deps = testDeps();
		const res = await handleArticleImportRequest(
			jsonRequest({
				html:
					"<html><head><title>T</title></head><body><article>" +
					'<p>Hello <a href="#foot">skip</a> <a href="https://example.com/x">article</a> body.</p>' +
					"</article></body></html>",
				url: "https://example.com/read",
			}),
			"user-1",
			deps,
		);

		expect(res.status).toBe(200);
		expect(deps.insertBook).toHaveBeenCalledWith(
			expect.objectContaining({
				content: "Hello skip article body.",
				linkRanges: '[{"href":"https://example.com/x","startWord":2,"endWord":2}]',
			}),
		);
	});

	it("fetches URL imports through the catalog proxy source", async () => {
		const bytes = new TextEncoder().encode(
			"<html><head><title>Catalog Title</title></head><body><article><p>Fetched body.</p></article></body></html>",
		).buffer as ArrayBuffer;
		const input: RawInput = {
			kind: "bytes",
			bytes,
			fileName: "catalog.html",
			mimeType: "text/html",
		};
		const fetchUrl = vi.fn(async () => ({ input, finalUrl: "https://example.com/final" }));
		const deps = testDeps({ fetchUrl, catalogUrl: "https://catalog.test" });

		const res = await handleArticleImportRequest(
			jsonRequest({ url: "https://example.com/start" }),
			"user-1",
			deps,
		);

		expect(res.status).toBe(200);
		expect(fetchUrl).toHaveBeenCalledWith("https://example.com/start", {
			catalogUrl: "https://catalog.test",
		});
		expect(deps.insertBook).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Catalog Title",
				content: "Fetched body.",
				sourceUrl: "https://example.com/final",
			}),
		);
	});

	it("retries with a fresh id on book_id collision", async () => {
		const ids = ["aaaaaaaa", "bbbbbbbb"];
		const generateBookId = vi.fn(() => ids.shift() ?? "ffffffff");
		const insertBook = vi
			.fn<NonNullable<ArticleImportDeps["insertBook"]>>()
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true);

		const res = await handleArticleImportRequest(
			jsonRequest({
				html: "<html><body><article><p>Body.</p></article></body></html>",
				url: "https://example.com/read",
			}),
			"user-1",
			{ ...testDeps(), generateBookId, insertBook },
		);

		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({ id: "bbbbbbbb" });
		expect(insertBook).toHaveBeenCalledTimes(2);
	});

	it("answers 413 with the quota when the account's storage is full", async () => {
		const insertBook = vi.fn<NonNullable<ArticleImportDeps["insertBook"]>>(async () => {
			throw new ContentQuotaExceededError({ usedBytes: 100, quotaBytes: 100 });
		});

		const res = await handleArticleImportRequest(
			jsonRequest({
				html: "<html><body><article><p>Body.</p></article></body></html>",
				url: "https://example.com/read",
			}),
			"user-1",
			{ ...testDeps(), insertBook },
		);

		expect(res.status).toBe(413);
		await expect(res.json()).resolves.toMatchObject({
			code: "content_quota_exceeded",
			usedBytes: 100,
			quotaBytes: 100,
		});
		expect(insertBook).toHaveBeenCalledTimes(1);
	});

	it("rejects http/https-only URLs in HTML payloads", async () => {
		const res = await handleArticleImportRequest(
			jsonRequest({ html: "<p>x</p>", url: "javascript:alert(1)" }),
			"user-1",
			testDeps(),
		);
		expect(res.status).toBe(400);
		await expect(res.json()).resolves.toEqual({ error: "Invalid URL" });
	});

	it("rate limits per user", async () => {
		const deps = testDeps({ checkLimit: () => ({ ok: false, retryAfter: 12 }) });
		const res = await handleArticleImportRequest(
			jsonRequest({ url: "https://example.com/start" }),
			"user-1",
			deps,
		);

		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("12");
		expect(deps.insertBook).not.toHaveBeenCalled();
	});
});

describe("handleArticleLookupRequest", () => {
	it("rejects missing url", async () => {
		const res = await handleArticleLookupRequest(
			new Request("https://lesefluss.test/api/import/article"),
			"u1",
		);
		expect(res.status).toBe(400);
	});

	it("rejects non-http lookup URLs", async () => {
		const lookupBookByUrl = vi.fn();
		const res = await handleArticleLookupRequest(
			new Request("https://lesefluss.test/api/import/article?url=javascript%3Aalert(1)"),
			"u1",
			{ lookupBookByUrl },
		);

		expect(res.status).toBe(400);
		await expect(res.json()).resolves.toEqual({ error: "Invalid URL" });
		expect(lookupBookByUrl).not.toHaveBeenCalled();
	});

	it("returns an existing URL import for the user", async () => {
		const lookupBookByUrl = vi.fn(async () => ({
			id: "book-1",
			title: "Saved Article",
			url: "https://example.com/read",
		}));
		const res = await handleArticleLookupRequest(
			new Request("https://lesefluss.test/api/import/article?url=https%3A%2F%2Fexample.com%2Fread"),
			"user-1",
			{ lookupBookByUrl },
		);

		expect(res.status).toBe(200);
		await expect(res.json()).resolves.toEqual({
			book: { id: "book-1", title: "Saved Article", url: "https://example.com/read" },
		});
		expect(lookupBookByUrl).toHaveBeenCalledWith("user-1", "https://example.com/read");
	});
});
