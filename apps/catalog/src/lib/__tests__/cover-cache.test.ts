import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const PUBLIC_IP = "127.0.0.1";
const fakeDns: Record<string, string> = {
	"www.gutenberg.org": PUBLIC_IP,
	"standardebooks.org": PUBLIC_IP,
	"evil.test": PUBLIC_IP,
	"www.royalroadcdn.com": PUBLIC_IP,
};

// The loopback upstream plays the public cover host; everything else goes through the real blocklist.
vi.mock("../safe-fetch.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../safe-fetch.js")>();
	const deps: import("../safe-fetch.js").SafeFetchDeps = {
		resolve: async (hostname) => {
			const address = fakeDns[hostname];
			if (!address) throw new Error(`ENOTFOUND ${hostname}`);
			return [{ address, family: 4 }];
		},
		isBlocked: (addr) => addr !== PUBLIC_IP && actual.isBlockedAddress(addr),
	};
	return {
		...actual,
		safeFetch: (url: string, init?: import("../safe-fetch.js").SafeFetchInit) =>
			actual.safeFetch(url, init, deps),
	};
});

const captureException = vi.fn();
vi.mock("../error-tracking.js", () => ({ captureException }));

const {
	COVER_REFRESH_AFTER_MS,
	MAX_COVER_BYTES,
	REFRESH_JITTER_MS,
	RETRY_AFTER_FAILURE_MS,
	createCoverFetcher,
	createCoverService,
	fetchCoverImage,
	refreshAfterMs,
} = await import("../cover-cache.js");
type CachedCover = import("../cover-cache.js").CachedCover;
type CoverImage = import("../cover-cache.js").CoverImage;
type CoverStore = import("../cover-cache.js").CoverStore;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const NEW_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const URL_A = "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg";
const URL_B = "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.v2.jpg";
/** Past the refresh age of every book, jitter included. */
const STALE = COVER_REFRESH_AFTER_MS + REFRESH_JITTER_MS;

function memoryStore() {
	const rows = new Map<string, CachedCover>();
	const store = {
		rows,
		puts: 0,
		touches: 0,
		async read(bookId: string) {
			return rows.get(bookId) ?? null;
		},
		async put(bookId: string, cover: CachedCover) {
			store.puts++;
			rows.set(bookId, cover);
		},
		async touch(bookId: string, fetchedAt: Date) {
			store.touches++;
			const row = rows.get(bookId);
			if (row) rows.set(bookId, { ...row, fetchedAt });
		},
	} satisfies CoverStore & Record<string, unknown>;
	return store;
}

function books(urls: Record<string, string | null>) {
	return async (bookId: string) => urls[bookId] ?? null;
}

function upstream(answers: Array<CoverImage | null>) {
	const calls: string[] = [];
	const fetchCover = async (url: string) => {
		calls.push(url);
		return answers.length > 1 ? (answers.shift() ?? null) : (answers[0] ?? null);
	};
	return { calls, fetchCover };
}

/** An upstream whose answers the test hands out one call at a time. */
function heldUpstream() {
	const calls: string[] = [];
	const pending: Array<(image: CoverImage | null) => void> = [];
	const fetchCover = (url: string) => {
		calls.push(url);
		return new Promise<CoverImage | null>((resolve) => pending.push(resolve));
	};
	return { calls, fetchCover, answer: (image: CoverImage | null) => pending.shift()?.(image) };
}

const jpeg = (bytes = JPEG): CoverImage => ({ contentType: "image/jpeg", bytes });
const served = (image: CoverImage) => ({ kind: "cover", cover: expect.objectContaining(image) });
const ONE_BOOK = books({ "gutenberg:84": URL_A });

describe("cover service", () => {
	it("fetches an uncached cover once, then serves it from the cache while the upstream is down", async () => {
		const store = memoryStore();
		const up = upstream([jpeg(), null]);
		const covers = createCoverService(ONE_BOOK, store, up.fetchCover);

		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(up.calls).toEqual([URL_A]);
		expect(store.rows.get("gutenberg:84")?.coverUrl).toBe(URL_A);
	});

	it("stores no failure: an uncached cover fails while the upstream is down and loads after the retry wait", async () => {
		let now = 1_000_000;
		const store = memoryStore();
		const up = upstream([null, jpeg()]);
		const covers = createCoverService(ONE_BOOK, store, up.fetchCover, { now: () => now });

		expect(await covers.get("gutenberg:84")).toEqual({ kind: "upstream-failed" });
		expect(store.rows.size).toBe(0);
		expect(await covers.get("gutenberg:84")).toEqual({ kind: "upstream-failed" });
		expect(up.calls).toEqual([URL_A]);

		now += RETRY_AFTER_FAILURE_MS;
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(up.calls).toEqual([URL_A, URL_A]);
	});

	it("serves a stale cover at once, refreshes it behind, and waits before retrying a failed refresh", async () => {
		let now = 1_000_000;
		const store = memoryStore();
		const up = upstream([jpeg(), null, jpeg(NEW_JPEG)]);
		const covers = createCoverService(ONE_BOOK, store, up.fetchCover, { now: () => now });
		await covers.get("gutenberg:84");

		now += STALE;
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		await vi.waitFor(() => expect(up.calls).toHaveLength(2));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(up.calls).toHaveLength(2);

		now += RETRY_AFTER_FAILURE_MS;
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(store.rows.get("gutenberg:84")?.bytes).toEqual(NEW_JPEG));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg(NEW_JPEG)));
		expect(up.calls).toHaveLength(3);
	});

	it("only marks a refreshed cover as fetched again when its bytes are unchanged", async () => {
		let now = 1_000_000;
		const store = memoryStore();
		const covers = createCoverService(ONE_BOOK, store, upstream([jpeg()]).fetchCover, {
			now: () => now,
		});
		await covers.get("gutenberg:84");

		now += STALE;
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(store.touches).toBe(1));
		expect(store.puts).toBe(1);
		expect(store.rows.get("gutenberg:84")?.fetchedAt.getTime()).toBe(now);
	});

	it("spreads the refresh age per book between 30 and 40 days", async () => {
		const ages = Array.from({ length: 50 }, (_, i) => refreshAfterMs(`gutenberg:${i}`));
		for (const age of ages) {
			expect(age).toBeGreaterThanOrEqual(COVER_REFRESH_AFTER_MS);
			expect(age).toBeLessThan(COVER_REFRESH_AFTER_MS + REFRESH_JITTER_MS);
		}
		expect(new Set(ages).size).toBeGreaterThan(40);
		expect(refreshAfterMs("gutenberg:7")).toBe(refreshAfterMs("gutenberg:7"));

		let now = 1_000_000;
		const store = memoryStore();
		const up = upstream([jpeg()]);
		const covers = createCoverService(ONE_BOOK, store, up.fetchCover, { now: () => now });
		await covers.get("gutenberg:84");
		now += refreshAfterMs("gutenberg:84") - 1;
		await covers.get("gutenberg:84");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(up.calls).toHaveLength(1);
		now += 1;
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(up.calls).toHaveLength(2));
	});

	it("does not hold a stale cover behind an upstream that hangs", async () => {
		let now = 1_000_000;
		const store = memoryStore();
		let calls = 0;
		const covers = createCoverService(
			ONE_BOOK,
			store,
			async () => (++calls === 1 ? jpeg() : new Promise<CoverImage | null>(() => {})),
			{ now: () => now },
		);
		await covers.get("gutenberg:84");

		now += STALE;
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(calls).toBe(2);
	});

	it("serves the old copy when the book's cover URL changed, and the new cover once it is fetched", async () => {
		const urls: Record<string, string | null> = { "gutenberg:84": URL_A };
		const store = memoryStore();
		const up = upstream([jpeg(), jpeg(NEW_JPEG)]);
		const covers = createCoverService(books(urls), store, up.fetchCover);
		await covers.get("gutenberg:84");

		urls["gutenberg:84"] = URL_B;
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		await vi.waitFor(() => expect(store.rows.get("gutenberg:84")?.coverUrl).toBe(URL_B));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg(NEW_JPEG)));
		expect(up.calls).toEqual([URL_A, URL_B]);
	});

	it("answers no-cover for an unknown book or one without a cover URL, without fetching", async () => {
		const up = upstream([jpeg()]);
		const covers = createCoverService(books({ "gutenberg:1": null }), memoryStore(), up.fetchCover);

		expect(await covers.get("gutenberg:1")).toEqual({ kind: "no-cover" });
		expect(await covers.get("gutenberg:missing")).toEqual({ kind: "no-cover" });
		expect(up.calls).toEqual([]);
	});

	it("still serves the fetched cover when storing it fails, and reports the failure", async () => {
		captureException.mockClear();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const store = memoryStore();
		store.put = async () => {
			throw new Error("disk full");
		};
		const covers = createCoverService(ONE_BOOK, store, upstream([jpeg()]).fetchCover);

		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		expect(captureException).toHaveBeenCalledTimes(1);
		expect(captureException).toHaveBeenCalledWith(
			expect.objectContaining({ message: "disk full" }),
			expect.anything(),
		);
		expect(error).toHaveBeenCalledTimes(2);
		error.mockRestore();
	});

	it("waits before retrying only the book whose fetch failed", async () => {
		const up = upstream([null, jpeg()]);
		const covers = createCoverService(
			books({ "gutenberg:1": URL_A, "gutenberg:2": URL_B }),
			memoryStore(),
			up.fetchCover,
		);

		expect(await covers.get("gutenberg:1")).toEqual({ kind: "upstream-failed" });
		expect(await covers.get("gutenberg:2")).toEqual(served(jpeg()));
		expect(await covers.get("gutenberg:1")).toEqual({ kind: "upstream-failed" });
		expect(up.calls).toEqual([URL_A, URL_B]);
	});

	it("stores a cover whose URL changed even when its bytes are the same", async () => {
		const urls: Record<string, string | null> = { "gutenberg:84": URL_A };
		const store = memoryStore();
		const covers = createCoverService(books(urls), store, upstream([jpeg()]).fetchCover);
		await covers.get("gutenberg:84");

		urls["gutenberg:84"] = URL_B;
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(store.rows.get("gutenberg:84")?.coverUrl).toBe(URL_B));
		expect(store.puts).toBe(2);
		expect(store.touches).toBe(0);
	});

	it("reports a throwing fetcher and treats it as a failed fetch", async () => {
		captureException.mockClear();
		const covers = createCoverService(ONE_BOOK, memoryStore(), async () => {
			throw new Error("boom");
		});

		expect(await covers.get("gutenberg:84")).toEqual({ kind: "upstream-failed" });
		expect(captureException).toHaveBeenCalledWith(
			expect.objectContaining({ message: "boom" }),
			expect.anything(),
		);
	});

	it("shares one upstream fetch between concurrent requests for the same cover", async () => {
		const store = memoryStore();
		const up = heldUpstream();
		const covers = createCoverService(ONE_BOOK, store, up.fetchCover);

		const both = Promise.all([covers.get("gutenberg:84"), covers.get("gutenberg:84")]);
		await vi.waitFor(() => expect(up.calls).toHaveLength(1));
		up.answer(jpeg());
		const results = await both;

		expect(results.map((r) => r.kind)).toEqual(["cover", "cover"]);
		expect(up.calls).toHaveLength(1);
		expect(store.puts).toBe(1);
	});

	it("caps concurrent upstream fetches: uncached covers queue up to a limit, then fail fast", async () => {
		const ids = ["a", "b", "c", "d"].map((x) => `gutenberg:${x}`);
		const up = heldUpstream();
		const covers = createCoverService(
			books(Object.fromEntries(ids.map((id) => [id, `${URL_A}?${id}`]))),
			memoryStore(),
			up.fetchCover,
			{ maxUpstreamFetches: 2, maxQueuedFetches: 1 },
		);

		const a = covers.get("gutenberg:a");
		const b = covers.get("gutenberg:b");
		const c = covers.get("gutenberg:c");
		const d = covers.get("gutenberg:d");
		expect(await d).toEqual({ kind: "upstream-failed" });
		expect(up.calls).toHaveLength(2);

		up.answer(jpeg());
		expect(await a).toEqual(served(jpeg()));
		await vi.waitFor(() => expect(up.calls).toHaveLength(3));
		up.answer(jpeg());
		up.answer(jpeg());
		expect((await Promise.all([b, c])).map((r) => r.kind)).toEqual(["cover", "cover"]);
	});

	it("skips a background refresh while every upstream slot is busy, without queueing it", async () => {
		let now = 1_000_000;
		const urls = { "gutenberg:84": URL_A, "gutenberg:85": URL_B };
		const store = memoryStore();
		const up = heldUpstream();
		const covers = createCoverService(books(urls), store, up.fetchCover, {
			now: () => now,
			maxUpstreamFetches: 1,
		});
		const first = covers.get("gutenberg:84");
		await vi.waitFor(() => expect(up.calls).toHaveLength(1));
		up.answer(jpeg());
		await first;

		now += STALE;
		const uncached = covers.get("gutenberg:85");
		await vi.waitFor(() => expect(up.calls).toHaveLength(2));
		expect(await covers.get("gutenberg:84")).toEqual(served(jpeg()));
		up.answer(jpeg(NEW_JPEG));
		await uncached;

		expect(up.calls).toEqual([URL_A, URL_B]);
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(up.calls).toEqual([URL_A, URL_B, URL_A]));
	});
});

describe("fetchCoverImage", () => {
	let handler: (req: IncomingMessage, res: ServerResponse) => void;
	let hits = 0;
	let server: http.Server;
	let port: number;

	beforeAll(async () => {
		server = http.createServer((req, res) => {
			hits++;
			handler(req, res);
		});
		port = await new Promise<number>((resolve) =>
			server.listen(0, PUBLIC_IP, () => resolve((server.address() as AddressInfo).port)),
		);
	});

	afterAll(
		() =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	);

	beforeEach(() => {
		hits = 0;
		handler = (_req, res) => {
			res.writeHead(200, { "content-type": "image/jpeg" });
			res.end(Buffer.from(JPEG));
		};
	});

	const coverUrl = (host = "www.gutenberg.org") =>
		`http://${host}:${port}/cache/epub/84/pg84.cover.medium.jpg`;

	it("returns the image bytes and its bare content type", async () => {
		handler = (_req, res) => {
			res.writeHead(200, { "content-type": "image/JPEG; charset=binary" });
			res.end(Buffer.from(JPEG));
		};

		expect(await fetchCoverImage(coverUrl())).toEqual({ contentType: "image/jpeg", bytes: JPEG });
	});

	it("accepts a Standard Ebooks cover", async () => {
		expect(await fetchCoverImage(coverUrl("standardebooks.org"))).toEqual(jpeg());
	});

	it("never contacts a host outside the cover sources", async () => {
		expect(await fetchCoverImage(coverUrl("evil.test"))).toBeNull();
		expect(hits).toBe(0);
	});

	it("fetches from the hosts a cover fetcher was made for, and only from them", async () => {
		const fetchWebCover = createCoverFetcher(["royalroadcdn.com"]);

		expect(await fetchWebCover(coverUrl("www.royalroadcdn.com"))).toEqual(jpeg());
		expect(await fetchCoverImage(coverUrl("www.royalroadcdn.com"))).toBeNull();
		expect(await fetchWebCover(coverUrl())).toBeNull();
		expect(hits).toBe(1);
	});

	it("refuses a redirect off the cover hosts", async () => {
		handler = (req, res) => {
			if (req.headers.host?.startsWith("evil.test")) {
				res.writeHead(200, { "content-type": "image/jpeg" });
				res.end(Buffer.from(JPEG));
				return;
			}
			res.writeHead(302, { location: coverUrl("evil.test") });
			res.end();
		};

		expect(await fetchCoverImage(coverUrl())).toBeNull();
	});

	it("refuses an upstream error answer", async () => {
		handler = (_req, res) => {
			res.writeHead(503, { "content-type": "image/jpeg" });
			res.end("down");
		};

		expect(await fetchCoverImage(coverUrl())).toBeNull();
	});

	it.each(["text/html", "image/svg+xml", ""])("refuses content type %j", async (type) => {
		handler = (_req, res) => {
			res.writeHead(200, type ? { "content-type": type } : {});
			res.end("<svg onload=alert(1)>");
		};

		expect(await fetchCoverImage(coverUrl())).toBeNull();
	});

	it("refuses a declared oversized body without reading it", async () => {
		handler = (_req, res) => {
			res.writeHead(200, {
				"content-type": "image/jpeg",
				"content-length": String(MAX_COVER_BYTES + 1),
			});
			// Never ends: only the declared-length guard can answer before the test times out.
			res.write(Buffer.from(JPEG));
		};

		expect(await fetchCoverImage(coverUrl())).toBeNull();
	});

	it("refuses a streamed body over the size cap", async () => {
		const big = Buffer.alloc(MAX_COVER_BYTES + 1);
		handler = (_req, res) => {
			res.writeHead(200, { "content-type": "image/jpeg", "transfer-encoding": "chunked" });
			res.end(big);
		};

		expect(await fetchCoverImage(coverUrl())).toBeNull();
	});

	it("refuses an empty body", async () => {
		handler = (_req, res) => {
			res.writeHead(200, { "content-type": "image/jpeg" });
			res.end();
		};

		expect(await fetchCoverImage(coverUrl())).toBeNull();
	});
});

describe("web-novel cover service", () => {
	const COVER = "https://www.royalroadcdn.com/public/covers-large/1-cover.jpg";

	it("caches a web-novel cover under its key and refuses a forged key without a fetch", async () => {
		const { webNovelCoverKey, webNovelCoverUrlOf } = await import("../web-novel-covers.js");
		const store = memoryStore();
		const up = upstream([jpeg()]);
		const covers = createCoverService(webNovelCoverUrlOf, store, up.fetchCover);
		const key = webNovelCoverKey("royalroad", COVER);

		expect(await covers.get(key)).toEqual(served(jpeg()));
		expect(await covers.get(key)).toEqual(served(jpeg()));
		expect(await covers.get("web:royalroad:https://evil.test/x.jpg")).toEqual({ kind: "no-cover" });
		expect(up.calls).toEqual([COVER]);
	});
});
