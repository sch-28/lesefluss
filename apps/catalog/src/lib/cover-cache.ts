import { captureException } from "./error-tracking.js";
import { safeFetch } from "./safe-fetch.js";
import { userAgent } from "./user-agent.js";

/** Gutenberg's medium covers are ~30 KB and SE thumbnails ~100 KB; anything near this is not a cover. */
export const MAX_COVER_BYTES = 2 * 1024 * 1024;
/** One row per catalog book bounds the count; this bounds the bytes should every cover grow. */
export const MAX_CACHE_BYTES = 4 * 1024 * 1024 * 1024;
export const COVER_REFRESH_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 10_000;

/** The sync only stores cover URLs from these two sources. */
const COVER_HOSTS = ["gutenberg.org", "standardebooks.org"];

/** SVG is left out on purpose: served from the catalog origin it could run script. */
const COVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export type CoverImage = { contentType: string; bytes: Uint8Array<ArrayBuffer> };
export type CachedCover = CoverImage & { coverUrl: string; fetchedAt: Date };

export type CoverStore = {
	/** The book's current cover URL and its cached copy; null when the book does not exist. */
	lookup(bookId: string): Promise<{ coverUrl: string | null; cached: CachedCover | null } | null>;
	put(bookId: string, cover: CachedCover): Promise<void>;
	totalBytes(): Promise<number>;
};

export type CoverFetcher = (url: string) => Promise<CoverImage | null>;

export type CoverResult =
	| { kind: "cover"; cover: CoverImage }
	| { kind: "no-cover" }
	| { kind: "upstream-failed" };

export type CoverService = { get(bookId: string): Promise<CoverResult> };

export function createCoverService(
	store: CoverStore,
	fetchCover: CoverFetcher,
	opts: { now?: () => number; maxCacheBytes?: number } = {},
): CoverService {
	const now = opts.now ?? Date.now;
	const maxCacheBytes = opts.maxCacheBytes ?? MAX_CACHE_BYTES;
	// A grid's first paint asks for the same uncached cover from many clients at once.
	const inFlight = new Map<string, Promise<CachedCover | null>>();

	let warnedFull = false;

	async function fetchAndStore(
		bookId: string,
		coverUrl: string,
		replaced: CachedCover | null,
	): Promise<CachedCover | null> {
		const image = await fetchCover(coverUrl);
		if (!image) return null;
		const cover: CachedCover = { ...image, coverUrl, fetchedAt: new Date(now()) };
		try {
			const freed = replaced?.bytes.byteLength ?? 0;
			if ((await store.totalBytes()) - freed + image.bytes.byteLength <= maxCacheBytes) {
				await store.put(bookId, cover);
			} else if (!warnedFull) {
				warnedFull = true;
				console.warn(
					`[covers] cache full at ${maxCacheBytes} bytes, new covers are served uncached`,
				);
				captureException(new Error("cover cache full"), { tags: { area: "covers" } });
			}
		} catch (err) {
			console.error(`[covers] storing ${bookId} failed:`, err);
			captureException(err, { tags: { area: "covers" }, extra: { bookId } });
		}
		return cover;
	}

	function refresh(
		bookId: string,
		coverUrl: string,
		replaced: CachedCover | null,
	): Promise<CachedCover | null> {
		const pending = inFlight.get(bookId);
		if (pending) return pending;
		const next = fetchAndStore(bookId, coverUrl, replaced).finally(() => inFlight.delete(bookId));
		inFlight.set(bookId, next);
		return next;
	}

	return {
		async get(bookId) {
			const found = await store.lookup(bookId);
			const coverUrl = found?.coverUrl;
			if (!coverUrl) return { kind: "no-cover" };
			const cached = found.cached;
			if (cached) {
				const stale =
					cached.coverUrl !== coverUrl ||
					now() - cached.fetchedAt.getTime() >= COVER_REFRESH_AFTER_MS;
				// Stale-while-revalidate: a slow or down upstream must not hold up a cover we already have.
				if (stale) void refresh(bookId, coverUrl, cached).catch(() => {});
				return { kind: "cover", cover: cached };
			}
			// Failures are never stored, so the next request tries the upstream again.
			const fresh = await refresh(bookId, coverUrl, null);
			return fresh ? { kind: "cover", cover: fresh } : { kind: "upstream-failed" };
		},
	};
}

export async function fetchCoverImage(url: string): Promise<CoverImage | null> {
	let host: string;
	try {
		host = new URL(url).hostname.toLowerCase();
	} catch {
		return null;
	}
	if (!isCoverHost(host)) {
		console.warn(`[covers] refusing cover host ${host}`);
		return null;
	}

	const fetched = await safeFetch(url, {
		headers: { "User-Agent": userAgent("cover cache"), Accept: "image/*" },
		signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
	});
	if ("reason" in fetched) {
		console.warn(`[covers] ${host}: ${fetched.reason}`);
		return null;
	}
	const { res, finalUrl } = fetched;
	const finalHost = new URL(finalUrl).hostname.toLowerCase();
	if (!isCoverHost(finalHost)) {
		console.warn(`[covers] ${host} redirected off the cover hosts to ${finalHost}`);
		await res.body?.cancel();
		return null;
	}
	const contentType =
		(res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
	const declared = Number(res.headers.get("content-length"));
	if (
		!res.ok ||
		!res.body ||
		!COVER_TYPES.has(contentType) ||
		(Number.isFinite(declared) && declared > MAX_COVER_BYTES)
	) {
		console.warn(`[covers] ${host} answered ${res.status} ${contentType || "no type"}`);
		await res.body?.cancel();
		return null;
	}

	const bytes = await readCapped(res.body, MAX_COVER_BYTES);
	if (!bytes || bytes.byteLength === 0) {
		console.warn(`[covers] ${host}: unreadable or oversized body`);
		return null;
	}
	return { contentType, bytes };
}

function isCoverHost(host: string): boolean {
	return COVER_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

async function readCapped(
	body: ReadableStream<Uint8Array>,
	maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				return null;
			}
			chunks.push(value);
		}
	} catch {
		return null;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}
