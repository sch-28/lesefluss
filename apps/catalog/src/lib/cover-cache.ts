import { createHash } from "node:crypto";
import { captureException } from "./error-tracking.js";
import { safeFetch } from "./safe-fetch.js";
import { userAgent } from "./user-agent.js";

/** Gutenberg's medium covers are ~30 KB and SE thumbnails ~100 KB; anything near this is not a cover. */
export const MAX_COVER_BYTES = 2 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
export const COVER_REFRESH_AFTER_MS = 30 * DAY_MS;
export const REFRESH_JITTER_MS = 10 * DAY_MS;
export const RETRY_AFTER_FAILURE_MS = 2 * 60 * 1000;
const MAX_UPSTREAM_FETCHES = 8;
/** Past this many fetches waiting for a slot, an uncached cover fails fast instead of queueing. */
const MAX_QUEUED_FETCHES = 64;
const MAX_RETRY_ENTRIES = 10_000;
const UPSTREAM_TIMEOUT_MS = 10_000;

/** The sync only stores cover URLs from these two sources. */
const COVER_HOSTS = ["gutenberg.org", "standardebooks.org"];

/** SVG is left out on purpose: served from the catalog origin it could run script. */
export const COVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export type CoverImage = { contentType: string; bytes: Uint8Array<ArrayBuffer> };
export type CachedCover = CoverImage & { coverUrl: string; fetchedAt: Date };

export type CoverStore = {
	read(bookId: string): Promise<CachedCover | null>;
	/** Evicts the oldest covers until this one fits under the store's cap. */
	put(bookId: string, cover: CachedCover): Promise<void>;
	/** Marks an unchanged cover as fetched again without rewriting its bytes. */
	touch(bookId: string, fetchedAt: Date): Promise<void>;
};

/** The book's current upstream cover URL; null when the book does not exist or has none. */
export type CoverUrlLookup = (bookId: string) => Promise<string | null>;

export type CoverFetcher = (url: string) => Promise<CoverImage | null>;

export type CoverResult =
	| { kind: "cover"; cover: CoverImage }
	| { kind: "no-cover" }
	| { kind: "upstream-failed" };

export type CoverService = { get(bookId: string): Promise<CoverResult> };

type CoverServiceOptions = {
	now?: () => number;
	maxUpstreamFetches?: number;
	maxQueuedFetches?: number;
};

export function createCoverService(
	coverUrlOf: CoverUrlLookup,
	store: CoverStore,
	fetchCover: CoverFetcher,
	opts: CoverServiceOptions = {},
): CoverService {
	const now = opts.now ?? Date.now;
	const upstream = createLimiter(
		opts.maxUpstreamFetches ?? MAX_UPSTREAM_FETCHES,
		opts.maxQueuedFetches ?? MAX_QUEUED_FETCHES,
	);
	// A grid's first paint asks for the same uncached cover from many clients at once.
	const inFlight = new Map<string, Promise<CoverImage | null>>();
	const retryAt = new Map<string, number>();
	let reportedStoreFailure = false;

	function markFailed(bookId: string) {
		const t = now();
		if (retryAt.size >= MAX_RETRY_ENTRIES) {
			for (const [id, at] of retryAt) if (at <= t) retryAt.delete(id);
		}
		retryAt.set(bookId, t + RETRY_AFTER_FAILURE_MS);
	}

	async function fetchAndStore(
		bookId: string,
		coverUrl: string,
		cached: CachedCover | null,
	): Promise<CoverImage | null> {
		let image: CoverImage | null;
		try {
			image = await fetchCover(coverUrl);
		} catch (err) {
			captureException(err, { tags: { area: "covers" }, extra: { bookId } });
			image = null;
		}
		if (!image) {
			markFailed(bookId);
			return null;
		}
		retryAt.delete(bookId);
		const fetchedAt = new Date(now());
		try {
			if (cached && sameCover(cached, coverUrl, image)) await store.touch(bookId, fetchedAt);
			else await store.put(bookId, { ...image, coverUrl, fetchedAt });
		} catch (err) {
			console.error(`[covers] storing ${bookId} failed:`, err);
			// A full or read-only volume fails every put; one report says so.
			if (!reportedStoreFailure) {
				reportedStoreFailure = true;
				captureException(err, { tags: { area: "covers" }, extra: { bookId } });
			}
		}
		return image;
	}

	/**
	 * A background refresh only takes a free upstream slot and never queues: during an outage
	 * the cached copy is good enough, and the slots stay free for covers nobody has yet.
	 */
	function refresh(
		bookId: string,
		coverUrl: string,
		cached: CachedCover | null,
	): Promise<CoverImage | null> {
		const pending = inFlight.get(bookId);
		if (pending) return pending;
		if ((retryAt.get(bookId) ?? 0) > now()) return Promise.resolve(null);
		const next = (async () => {
			const slot = cached ? upstream.tryAcquire() : await upstream.acquire();
			if (!slot) return null;
			try {
				return await fetchAndStore(bookId, coverUrl, cached);
			} finally {
				upstream.release();
			}
		})().finally(() => inFlight.delete(bookId));
		inFlight.set(bookId, next);
		return next;
	}

	return {
		async get(bookId) {
			const coverUrl = await coverUrlOf(bookId);
			if (!coverUrl) return { kind: "no-cover" };
			const cached = await store.read(bookId);
			if (cached) {
				const stale =
					cached.coverUrl !== coverUrl ||
					now() - cached.fetchedAt.getTime() >= refreshAfterMs(bookId);
				// Stale-while-revalidate: a slow or down upstream must not hold up a cover we already have.
				if (stale) {
					void refresh(bookId, coverUrl, cached).catch((err) =>
						captureException(err, { tags: { area: "covers" }, extra: { bookId } }),
					);
				}
				return { kind: "cover", cover: cached };
			}
			// Failures are never stored, so a later request tries the upstream again.
			const fresh = await refresh(bookId, coverUrl, null);
			return fresh ? { kind: "cover", cover: fresh } : { kind: "upstream-failed" };
		},
	};
}

/** Spreads the refresh of covers first fetched together over REFRESH_JITTER_MS, stable per book. */
export function refreshAfterMs(bookId: string): number {
	const spread = createHash("sha256").update(bookId).digest().readUInt32BE(0);
	return COVER_REFRESH_AFTER_MS + (spread % REFRESH_JITTER_MS);
}

function sameCover(cached: CachedCover, coverUrl: string, image: CoverImage): boolean {
	return (
		cached.coverUrl === coverUrl &&
		cached.contentType === image.contentType &&
		Buffer.from(cached.bytes).equals(image.bytes)
	);
}

function createLimiter(maxActive: number, maxQueued: number) {
	let active = 0;
	const queue: Array<() => void> = [];
	const tryAcquire = () => {
		if (active >= maxActive) return false;
		active++;
		return true;
	};
	return {
		tryAcquire,
		acquire(): Promise<boolean> {
			if (tryAcquire()) return Promise.resolve(true);
			if (queue.length >= maxQueued) return Promise.resolve(false);
			return new Promise((resolve) =>
				queue.push(() => {
					active++;
					resolve(true);
				}),
			);
		},
		release() {
			active--;
			queue.shift()?.();
		},
	};
}

/** Fetches covers only from `hosts` and their subdomains, redirects included. */
export function createCoverFetcher(hosts: readonly string[]): CoverFetcher {
	return (url) => fetchFromHosts(url, hosts);
}

export const fetchCoverImage: CoverFetcher = createCoverFetcher(COVER_HOSTS);

async function fetchFromHosts(url: string, hosts: readonly string[]): Promise<CoverImage | null> {
	let host: string;
	try {
		host = new URL(url).hostname.toLowerCase();
	} catch {
		return null;
	}
	if (!isHostOf(host, hosts)) {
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
	if (!isHostOf(finalHost, hosts)) {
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

export function isHostOf(host: string, allowed: readonly string[]): boolean {
	const lower = host.toLowerCase();
	return allowed.some((h) => lower === h || lower.endsWith(`.${h}`));
}
