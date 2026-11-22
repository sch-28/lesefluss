import {
	type BookPayload,
	type DomParserFactory,
	type DomParserLike,
	fetchUrlToRawInput,
	generateBookId,
	ImportLimitError,
	importTokenizerVersion,
	type RawInput,
	runImportPipeline,
	utf8ByteLength,
} from "@lesefluss/book-import";
import {
	byteRangeToWordRange,
	checkBookMarkup,
	LEGACY_IMPORT_TOKENIZER_VERSION,
	MAX_SYNCED_MARKUP_CHARS,
	serializeBookMarkup,
	WordIndex,
} from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import { z } from "zod";
import { db } from "~/db";
import { syncBooks } from "~/db/schema";
import { catalogBase } from "~/lib/catalog";
import {
	ContentQuotaExceededError,
	contentQuotaExceededResponse,
	newRowBlobBytes,
	reserveContentQuota,
} from "~/lib/content-quota";
import { checkLimit } from "~/lib/rate-limit";

const MAX_DIRECT_HTML_BYTES = 5 * 1024 * 1024;
/** One request's parse holds a server worker; a page that takes longer is refused. */
const MAX_ARTICLE_IMPORT_MS = 20_000;

/**
 * ARTICLE_BOOK_FORMAT=on saves articles with the book-format importer: tokenizer
 * v2 books with markup, which clients older than 3.0 never receive. Unset or
 * invalid -> off, the legacy importer's v1 text every client can read.
 */
export function articleBookFormatFromEnv(raw: string | undefined): boolean {
	const value = raw?.trim();
	if (!value) return false;
	const parsed = z.enum(["on", "off"]).safeParse(value);
	if (!parsed.success)
		console.warn("article-import: ARTICLE_BOOK_FORMAT is invalid, keeping it off");
	return parsed.data === "on";
}

const ARTICLE_BOOK_FORMAT = articleBookFormatFromEnv(process.env.ARTICLE_BOOK_FORMAT);

const UrlImportSchema = z
	.object({
		url: z.string().trim().min(1).max(2000),
	})
	.strict();

const HtmlImportSchema = z
	.object({
		html: z
			.string()
			.min(1)
			.refine((html) => utf8ByteLength(html) <= MAX_DIRECT_HTML_BYTES, {
				message: "HTML is too large",
			}),
		url: z.string().trim().min(1).max(2000),
		title: z.string().trim().min(1).max(500).optional(),
	})
	.strict();

const ArticleImportSchema = z.union([HtmlImportSchema, UrlImportSchema]);

type ArticleImportPayload = z.infer<typeof ArticleImportSchema>;

type ImportInput = {
	input: RawInput;
	finalUrl: string;
	titleOverride?: string;
};

type ArticleLookupBook = {
	id: string;
	title: string;
	url: string | null;
};

export type ArticleLookupDeps = {
	lookupBookByUrl?: (userId: string, url: string) => Promise<ArticleLookupBook | null>;
};

export type ArticleImportDeps = {
	fetchUrl?: typeof fetchUrlToRawInput;
	domParser?: DomParserFactory;
	generateBookId?: typeof generateBookId;
	/** False on a book id collision; throws `ContentQuotaExceededError` when the row does not fit. */
	insertBook?: (row: typeof syncBooks.$inferInsert) => Promise<boolean>;
	checkLimit?: typeof checkLimit;
	catalogUrl?: string;
	/** The clock the parse's time limit runs on. */
	now?: () => number;
	/** Overrides ARTICLE_BOOK_FORMAT. */
	articleBookFormat?: boolean;
};

export async function handleArticleLookupRequest(
	request: Request,
	userId: string,
	deps: ArticleLookupDeps = {},
): Promise<Response> {
	const url = new URL(request.url).searchParams.get("url");
	if (!url) return Response.json({ error: "Missing URL" }, { status: 400 });

	let normalized: string;
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("INVALID_URL");
		normalized = parsed.toString();
	} catch {
		return Response.json({ error: "Invalid URL" }, { status: 400 });
	}

	const lookup = deps.lookupBookByUrl ?? lookupSyncBookByUrl;
	return Response.json({ book: await lookup(userId, normalized) });
}

async function lookupSyncBookByUrl(userId: string, url: string): Promise<ArticleLookupBook | null> {
	const [book] = await db
		.select({
			id: syncBooks.bookId,
			title: syncBooks.title,
			url: syncBooks.sourceUrl,
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.source, "url"),
				eq(syncBooks.sourceUrl, url),
				eq(syncBooks.deleted, false),
			),
		)
		.limit(1);

	return book ?? null;
}

export async function handleArticleImportRequest(
	request: Request,
	userId: string,
	deps: ArticleImportDeps = {},
): Promise<Response> {
	const limited = enforceImportRateLimit(userId, deps.checkLimit ?? checkLimit);
	if (limited) return limited;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON" }, { status: 400 });
	}

	const parsed = ArticleImportSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json(
			{ error: "Invalid payload", issues: parsed.error.issues },
			{ status: 400 },
		);
	}

	let importInput: ImportInput;
	try {
		importInput = await resolveImportInput(parsed.data, deps);
	} catch (err) {
		return importErrorResponse(err);
	}

	const bookFormat = deps.articleBookFormat ?? ARTICLE_BOOK_FORMAT;
	let payload: BookPayload;
	try {
		payload = await runImportPipeline(importInput.input, {
			domParser: deps.domParser ?? createLinkedomParser,
			...(bookFormat && {
				bookFormat: { article: true, limitMs: MAX_ARTICLE_IMPORT_MS, now: deps.now },
			}),
		});
	} catch (err) {
		if (err instanceof ImportLimitError && err.message === "IMPORT_TOO_LARGE")
			return Response.json({ error: "Article is too large" }, { status: 413 });
		console.warn("[article-import] parse failed:", err);
		return Response.json({ error: "Import failed" }, { status: 422 });
	}
	if (!payload.content.trim()) {
		return Response.json({ error: "Article has no readable content" }, { status: 422 });
	}

	const now = new Date();
	const genId = deps.generateBookId ?? generateBookId;
	const insert = deps.insertBook ?? insertSyncBook;
	const title = importInput.titleOverride ?? payload.title;
	const words = bookFormat ? bookFormatWords(payload) : legacyWords(payload);

	// 8 hex chars = 32 bits, so collisions are rare but possible for power users.
	// On unique-violation against (user_id, book_id), retry once with a fresh id.
	let bookId = genId();
	try {
		let inserted = await insert(buildRow(bookId));
		if (!inserted) {
			bookId = genId();
			inserted = await insert(buildRow(bookId));
			if (!inserted) {
				return Response.json({ error: "Import failed" }, { status: 500 });
			}
		}
	} catch (err) {
		if (err instanceof ContentQuotaExceededError) return contentQuotaExceededResponse(err.quota);
		throw err;
	}

	return Response.json({ id: bookId });

	function buildRow(id: string): typeof syncBooks.$inferInsert {
		return {
			userId,
			bookId: id,
			originUserId: userId,
			originBookId: id,
			title,
			author: payload.author ?? null,
			fileSize: utf8ByteLength(payload.content),
			content: payload.content,
			coverImage: payload.coverImage ?? null,
			...words,
			source: "url",
			catalogId: null,
			sourceUrl: importInput.finalUrl,
			seriesId: null,
			chapterIndex: null,
			chapterSourceUrl: null,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: now,
		};
	}
}

async function resolveImportInput(
	payload: ArticleImportPayload,
	deps: ArticleImportDeps,
): Promise<ImportInput> {
	if ("html" in payload) {
		let url: URL;
		try {
			url = new URL(payload.url);
		} catch {
			throw new Error("INVALID_URL");
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("INVALID_URL");
		return {
			finalUrl: url.toString(),
			titleOverride: payload.title,
			input: {
				kind: "bytes",
				bytes: new TextEncoder().encode(payload.html).buffer as ArrayBuffer,
				fileName: `${safeHostname(url)}.html`,
				mimeType: "text/html",
			},
		};
	}

	return (deps.fetchUrl ?? fetchUrlToRawInput)(payload.url, {
		catalogUrl: deps.catalogUrl ?? catalogBase(),
	});
}

async function insertSyncBook(row: typeof syncBooks.$inferInsert): Promise<boolean> {
	return db.transaction(async (tx) => {
		await reserveContentQuota(tx, row.userId, newRowBlobBytes(row));
		const result = await tx
			.insert(syncBooks)
			.values(row)
			.onConflictDoNothing({
				target: [syncBooks.userId, syncBooks.bookId],
			});
		return (result.rowCount ?? 0) > 0;
	});
}

function enforceImportRateLimit(userId: string, limit: typeof checkLimit): Response | null {
	const { ok, retryAfter } = limit(`article-import:${userId}`, { max: 20, windowMs: 60_000 });
	if (ok) return null;
	return Response.json(
		{ error: "Too many requests" },
		{ status: 429, headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined },
	);
}

function createLinkedomParser(): DomParserLike {
	return new LinkedomDOMParser() as unknown as DomParserLike;
}

/** The fields that count words, as the app's own import of the same page stores them. */
function bookFormatWords(payload: BookPayload) {
	const tokenizerVersion = importTokenizerVersion(payload);
	const wordIndex = WordIndex.build(payload.content, tokenizerVersion);
	return {
		wordCount: wordIndex.wordCount,
		markup: checkedMarkup(payload),
		tokenizerVersion,
		chapters: serializeChapters(payload, wordIndex),
		linkRanges: serializeLinkRanges(payload, wordIndex),
	};
}

/** The fields exactly as the server wrote them before the book-format importer. */
function legacyWords(payload: BookPayload) {
	return {
		wordCount: countWords(payload.content),
		tokenizerVersion: LEGACY_IMPORT_TOKENIZER_VERSION,
		chapters: payload.chapters ? JSON.stringify(payload.chapters) : null,
		linkRanges: serializeLinkRanges(
			payload,
			WordIndex.build(payload.content, LEGACY_IMPORT_TOKENIZER_VERSION),
		),
	};
}

/** The same intake check a pushed book's markup passes; markup that fails it is left out and the book keeps its text. */
function checkedMarkup(payload: BookPayload) {
	if (!payload.markup) return null;
	const checked = checkBookMarkup(JSON.parse(JSON.stringify(payload.markup)), payload.content);
	if (!checked.ok) {
		console.warn(`[article-import] dropped markup: ${checked.reason}`);
		return null;
	}
	if (serializeBookMarkup(checked.markup).length <= MAX_SYNCED_MARKUP_CHARS) return checked.markup;
	console.warn("[article-import] dropped markup: larger than a push may carry");
	return null;
}

/** Chapters as `{ title, startWord, level? }`, the shape the app stores for the same import. */
function serializeChapters(payload: BookPayload, wi: WordIndex): string | null {
	if (!payload.chapters?.length) return null;
	return JSON.stringify(
		payload.chapters.map((ch) => ({
			title: ch.title,
			startWord: wi.firstShownWord(ch.startByte),
			...(ch.level && { level: ch.level }),
		})),
	);
}

/**
 * Convert the parser's byte-offset link ranges to the word-offset JSON the
 * device stores and the reader renders, counted by the book's own tokenizer
 * so they match the word index the reader rebuilds on pull. Returns null when
 * there are no links.
 */
function serializeLinkRanges(payload: BookPayload, wi: WordIndex): string | null {
	if (!payload.linkRanges?.length) return null;
	const ranges = payload.linkRanges.map((l) => ({
		href: l.href,
		...byteRangeToWordRange(wi, l.startByte, l.endByte),
	}));
	return JSON.stringify(ranges);
}

function countWords(content: string): number {
	return content.match(/\S+/g)?.length ?? 0;
}

function safeHostname(url: URL): string {
	return url.hostname.replace(/^www\./, "") || "article";
}

function importErrorResponse(err: unknown): Response {
	const message = err instanceof Error ? err.message : "FETCH_FAILED";
	if (message === "INVALID_URL") {
		return Response.json({ error: "Invalid URL" }, { status: 400 });
	}
	if (message === "TOO_LARGE")
		return Response.json({ error: "Article is too large" }, { status: 413 });
	return Response.json({ error: "Article fetch failed" }, { status: 502 });
}
