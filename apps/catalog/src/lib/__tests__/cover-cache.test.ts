import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const PUBLIC_IP = "127.0.0.1";
const fakeDns: Record<string, string> = {
	"www.gutenberg.org": PUBLIC_IP,
	"standardebooks.org": PUBLIC_IP,
	"evil.test": PUBLIC_IP,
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

const { COVER_REFRESH_AFTER_MS, MAX_COVER_BYTES, createCoverService, fetchCoverImage } =
	await import("../cover-cache.js");
type CachedCover = import("../cover-cache.js").CachedCover;
type CoverImage = import("../cover-cache.js").CoverImage;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const NEW_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const URL_A = "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg";
const URL_B = "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.v2.jpg";

function memoryStore(books: Record<string, string | null>) {
	const rows = new Map<string, CachedCover>();
	return {
		rows,
		puts: 0,
		async lookup(bookId: string) {
			if (!(bookId in books)) return null;
			return { coverUrl: books[bookId] ?? null, cached: rows.get(bookId) ?? null };
		},
		async put(bookId: string, cover: CachedCover) {
			this.puts++;
			rows.set(bookId, cover);
		},
		async totalBytes() {
			let total = 0;
			for (const r of rows.values()) total += r.bytes.byteLength;
			return total;
		},
	};
}

function upstream(answers: Array<CoverImage | null>) {
	const calls: string[] = [];
	const fetchCover = async (url: string) => {
		calls.push(url);
		return answers.length > 1 ? (answers.shift() ?? null) : (answers[0] ?? null);
	};
	return { calls, fetchCover };
}

const jpeg = (bytes = JPEG): CoverImage => ({ contentType: "image/jpeg", bytes });

describe("cover service", () => {
	it("fetches an uncached cover once, then serves it from the cache while the upstream is down", async () => {
		const store = memoryStore({ "gutenberg:84": URL_A });
		const up = upstream([jpeg(), null]);
		const covers = createCoverService(store, up.fetchCover);

		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		expect(up.calls).toEqual([URL_A]);
		expect(store.rows.get("gutenberg:84")?.coverUrl).toBe(URL_A);
	});

	it("stores no failure: an uncached cover fails while the upstream is down and loads once it is back", async () => {
		const store = memoryStore({ "gutenberg:84": URL_A });
		const up = upstream([null, jpeg()]);
		const covers = createCoverService(store, up.fetchCover);

		expect(await covers.get("gutenberg:84")).toEqual({ kind: "upstream-failed" });
		expect(store.rows.size).toBe(0);
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		expect(up.calls).toEqual([URL_A, URL_A]);
	});

	it("serves a cover older than the refresh age at once, refreshes it behind, and keeps it when that fails", async () => {
		let now = 1_000_000;
		const store = memoryStore({ "gutenberg:84": URL_A });
		const up = upstream([jpeg(), null, jpeg(NEW_JPEG)]);
		const covers = createCoverService(store, up.fetchCover, { now: () => now });
		await covers.get("gutenberg:84");

		now += COVER_REFRESH_AFTER_MS + 1;
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		await vi.waitFor(() => expect(up.calls).toHaveLength(2));
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		await vi.waitFor(() => expect(store.rows.get("gutenberg:84")?.bytes).toEqual(NEW_JPEG));
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg(NEW_JPEG)),
		});
		expect(up.calls).toHaveLength(3);
	});

	it("does not hold a stale cover behind an upstream that hangs", async () => {
		let now = 1_000_000;
		const store = memoryStore({ "gutenberg:84": URL_A });
		let calls = 0;
		const covers = createCoverService(
			store,
			async () => (++calls === 1 ? jpeg() : new Promise<CoverImage | null>(() => {})),
			{ now: () => now },
		);
		await covers.get("gutenberg:84");

		now += COVER_REFRESH_AFTER_MS + 1;
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		expect(calls).toBe(2);
	});

	it("serves the old copy when the book's cover URL changed, and the new cover once it is fetched", async () => {
		const books: Record<string, string | null> = { "gutenberg:84": URL_A };
		const store = memoryStore(books);
		const up = upstream([jpeg(), null, jpeg(NEW_JPEG)]);
		const covers = createCoverService(store, up.fetchCover);
		await covers.get("gutenberg:84");

		books["gutenberg:84"] = URL_B;
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		await vi.waitFor(() => expect(up.calls).toHaveLength(2));
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(store.rows.get("gutenberg:84")?.coverUrl).toBe(URL_B));
		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg(NEW_JPEG)),
		});
		expect(up.calls).toEqual([URL_A, URL_B, URL_B]);
	});

	it("answers no-cover for an unknown book or one without a cover URL, without fetching", async () => {
		const up = upstream([jpeg()]);
		const covers = createCoverService(memoryStore({ "gutenberg:1": null }), up.fetchCover);

		expect(await covers.get("gutenberg:1")).toEqual({ kind: "no-cover" });
		expect(await covers.get("gutenberg:missing")).toEqual({ kind: "no-cover" });
		expect(up.calls).toEqual([]);
	});

	it("serves but does not store a cover once the cache is full, and reports that once", async () => {
		captureException.mockClear();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const store = memoryStore({
			"gutenberg:84": URL_A,
			"gutenberg:85": URL_A,
			"gutenberg:86": URL_A,
		});
		const covers = createCoverService(store, upstream([jpeg()]).fetchCover, {
			maxCacheBytes: JPEG.byteLength,
		});

		await covers.get("gutenberg:84");
		expect(await covers.get("gutenberg:85")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		await covers.get("gutenberg:86");
		expect([...store.rows.keys()]).toEqual(["gutenberg:84"]);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(captureException).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it("replaces a stale cover at the cap, since the old copy's bytes are freed", async () => {
		let now = 1_000_000;
		const store = memoryStore({ "gutenberg:84": URL_A });
		const same = new Uint8Array(JPEG.byteLength).fill(7);
		const covers = createCoverService(store, upstream([jpeg(), jpeg(same)]).fetchCover, {
			now: () => now,
			maxCacheBytes: JPEG.byteLength,
		});
		await covers.get("gutenberg:84");

		now += COVER_REFRESH_AFTER_MS + 1;
		await covers.get("gutenberg:84");
		await vi.waitFor(() => expect(store.rows.get("gutenberg:84")?.bytes).toEqual(same));
	});

	it("still serves the fetched cover when storing it fails, and reports the failure", async () => {
		captureException.mockClear();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const store = memoryStore({ "gutenberg:84": URL_A });
		store.put = async () => {
			throw new Error("db down");
		};
		const covers = createCoverService(store, upstream([jpeg()]).fetchCover);

		expect(await covers.get("gutenberg:84")).toEqual({
			kind: "cover",
			cover: expect.objectContaining(jpeg()),
		});
		expect(captureException).toHaveBeenCalledWith(
			expect.objectContaining({ message: "db down" }),
			expect.anything(),
		);
		error.mockRestore();
	});

	it("shares one upstream fetch between concurrent requests for the same cover", async () => {
		const store = memoryStore({ "gutenberg:84": URL_A });
		let release: (image: CoverImage) => void = () => {};
		const calls: string[] = [];
		const covers = createCoverService(store, (url) => {
			calls.push(url);
			return new Promise((resolve) => {
				release = resolve;
			});
		});

		const both = Promise.all([covers.get("gutenberg:84"), covers.get("gutenberg:84")]);
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		release(jpeg());
		const results = await both;

		expect(results.map((r) => r.kind)).toEqual(["cover", "cover"]);
		expect(calls).toHaveLength(1);
		expect(store.puts).toBe(1);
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
