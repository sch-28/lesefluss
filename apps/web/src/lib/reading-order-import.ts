import type { DomParserLike } from "@lesefluss/book-import";
import {
	READING_ORDER_HOSTS,
	readingOrderPageLines,
} from "@lesefluss/book-import/reading-list/reading-order-page";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import { z } from "zod";
import { checkLimit } from "~/lib/rate-limit";

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const ReadingOrderImportSchema = z.object({ url: z.string().trim().min(1).max(2000) }).strict();

export type ReadingOrderImportDeps = {
	fetch?: typeof fetch;
	checkLimit?: typeof checkLimit;
	domParser?: () => DomParserLike;
	timeoutMs?: number;
};

type FailureCode =
	| "HOST_NOT_ALLOWED"
	| "FETCH_FAILED"
	| "TIMEOUT"
	| "TOO_LARGE"
	| "NOT_HTML"
	| "NO_READING_ORDER";

class ReadingOrderFetchError extends Error {
	declare message: FailureCode;
}

const STATUS: Record<FailureCode, number> = {
	HOST_NOT_ALLOWED: 400,
	FETCH_FAILED: 502,
	TIMEOUT: 504,
	TOO_LARGE: 413,
	NOT_HTML: 422,
	NO_READING_ORDER: 422,
};

/**
 * The URL when the server may fetch it: https on the default port, no user
 * info, and a host on the reading-order allowlist. Everything else is refused,
 * so the route can never be used to reach another host.
 */
export function allowedReadingOrderUrl(raw: string | URL, base?: URL): URL | null {
	let url: URL;
	try {
		url = new URL(raw, base);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return null;
	if (!READING_ORDER_HOSTS.includes(url.hostname.toLowerCase())) return null;
	url.hash = "";
	return url;
}

/**
 * Turn an allowlisted reading-order page into its name and issue lines; the
 * client parses the lines into a preview, so this route returns text only,
 * never the page. Redirects are followed by hand, each hop checked against
 * the allowlist again, under one time limit and a byte cap.
 */
export async function handleReadingOrderImportRequest(
	request: Request,
	userId: string,
	deps: ReadingOrderImportDeps = {},
): Promise<Response> {
	const { ok, retryAfter } = (deps.checkLimit ?? checkLimit)(`reading-order-import:${userId}`, {
		max: 10,
		windowMs: 60_000,
	});
	if (!ok)
		return Response.json(
			{ error: "Too many requests" },
			{ status: 429, headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined },
		);

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON" }, { status: 400 });
	}
	const parsed = ReadingOrderImportSchema.safeParse(body);
	if (!parsed.success) return Response.json({ error: "Invalid payload" }, { status: 400 });

	const url = allowedReadingOrderUrl(parsed.data.url);
	if (!url) return failure("HOST_NOT_ALLOWED");

	try {
		const { html, finalUrl } = await fetchPage(url, deps);
		const domParser = (deps.domParser ?? createLinkedomParser)();
		const page = readingOrderPageLines(html, domParser);
		if (page.lines.length === 0) return failure("NO_READING_ORDER");
		return Response.json({ name: page.name, lines: page.lines, url: finalUrl.toString() });
	} catch (err) {
		if (err instanceof ReadingOrderFetchError) return failure(err.message);
		console.warn("[reading-order-import] failed:", err);
		return failure("FETCH_FAILED");
	}
}

function failure(code: FailureCode): Response {
	return Response.json({ error: code }, { status: STATUS[code] });
}

async function fetchPage(
	start: URL,
	deps: ReadingOrderImportDeps,
): Promise<{ html: string; finalUrl: URL }> {
	const fetchImpl = deps.fetch ?? fetch;
	const signal = AbortSignal.timeout(deps.timeoutMs ?? FETCH_TIMEOUT_MS);
	let url = start;
	try {
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const response = await fetchImpl(url, {
				redirect: "manual",
				signal,
				headers: { accept: "text/html", "user-agent": "Lesefluss reading-order import" },
			});
			if (response.status >= 300 && response.status < 400) {
				await response.body?.cancel();
				const next = allowedReadingOrderUrl(response.headers.get("location") ?? "", url);
				if (!next) throw new ReadingOrderFetchError("HOST_NOT_ALLOWED");
				url = next;
				continue;
			}
			if (!response.ok) {
				await response.body?.cancel();
				throw new ReadingOrderFetchError("FETCH_FAILED");
			}
			const type = response.headers.get("content-type") ?? "";
			if (!/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) {
				await response.body?.cancel();
				throw new ReadingOrderFetchError("NOT_HTML");
			}
			return { html: await readCapped(response), finalUrl: url };
		}
	} catch (err) {
		if (err instanceof ReadingOrderFetchError) throw err;
		if (signal.aborted) throw new ReadingOrderFetchError("TIMEOUT");
		throw new ReadingOrderFetchError("FETCH_FAILED");
	}
	throw new ReadingOrderFetchError("FETCH_FAILED");
}

async function readCapped(response: Response): Promise<string> {
	const declared = Number(response.headers.get("content-length"));
	if (declared > MAX_PAGE_BYTES) {
		await response.body?.cancel();
		throw new ReadingOrderFetchError("TOO_LARGE");
	}
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_PAGE_BYTES) {
			await reader.cancel();
			throw new ReadingOrderFetchError("TOO_LARGE");
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}

function createLinkedomParser(): DomParserLike {
	return new LinkedomDOMParser() as unknown as DomParserLike;
}
