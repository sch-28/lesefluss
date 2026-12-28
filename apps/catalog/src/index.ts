import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type HttpBindings, serve } from "@hono/node-server";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import cron from "node-cron";
import { db } from "./db/index.js";
import { migrate } from "./db/migrate.js";
import { catalogBooks } from "./db/schema.js";
import { env } from "./env.js";
import { createCoverFetcher, createCoverService, fetchCoverImage } from "./lib/cover-cache.js";
import { diskCoverStore, MAX_WEB_COVER_CACHE_BYTES } from "./lib/cover-store.js";
import { captureException, flushErrorTracking } from "./lib/error-tracking.js";
import { warmGenreCounts } from "./lib/genre-counts.js";
import { loadMusicLibrary } from "./lib/music-library.js";
import { WEB_NOVEL_COVER_HOST_LIST, webNovelCoverUrlOf } from "./lib/web-novel-covers.js";
import { coversRateLimit, dictRateLimit, rateLimit } from "./middleware/rate-limit.js";
import { adminRoute } from "./routes/admin.js";
import { booksRoute } from "./routes/books.js";
import { createCoversRoute } from "./routes/covers.js";
import { dictionaryRoute } from "./routes/dictionary.js";
import { genresRoute } from "./routes/genres.js";
import { healthRoute } from "./routes/health.js";
import { landingRoute } from "./routes/landing.js";
import { languagesRoute } from "./routes/languages.js";
import { createMusicRoute } from "./routes/music.js";
import { proxyRoute } from "./routes/proxy.js";
import { searchRoute } from "./routes/search.js";
import { shelvesRoute } from "./routes/shelves.js";
import { statsRoute } from "./routes/stats.js";
import { tagsRoute } from "./routes/tags.js";
import { backfillDerivedColumns, cleanStoredTitles } from "./sync/backfill.js";
import { runSync } from "./sync/orchestrator.js";
import { crawlConfig, runWordCountCrawler } from "./sync/word-count-crawler.js";

async function bookCoverUrl(bookId: string): Promise<string | null> {
	const [row] = await db
		.select({ coverUrl: catalogBooks.coverUrl })
		.from(catalogBooks)
		.where(eq(catalogBooks.id, bookId))
		.limit(1);
	return row?.coverUrl ?? null;
}

async function main() {
	await migrate();

	if (process.env.NODE_ENV === "production" && !env.COVER_CACHE_DIR_SET) {
		console.warn(
			`[covers] COVER_CACHE_DIR unset: covers cached in ${env.COVER_CACHE_DIR} are lost on redeploy`,
		);
	}
	const coverStore = diskCoverStore(env.COVER_CACHE_DIR);
	const webCoverStore = diskCoverStore(join(env.COVER_CACHE_DIR, "web"), MAX_WEB_COVER_CACHE_BYTES);

	const app = new Hono<{ Bindings: HttpBindings }>();

	app.onError((err, c) => {
		if (err instanceof HTTPException) {
			if (err.status >= 500) {
				captureException(err, {
					tags: {
						kind: "request",
						method: c.req.method,
						status: String(err.status),
					},
					extra: {
						path: new URL(c.req.url).pathname,
					},
				});
			}
			return err.getResponse();
		}
		captureException(err, {
			tags: {
				kind: "request",
				method: c.req.method,
			},
			extra: {
				path: new URL(c.req.url).pathname,
			},
		});
		console.error("[catalog] unhandled request error:", err);
		return c.json({ error: "internal server error" }, 500);
	});

	// Before the app-wide CORS and rate limit: the route brings its own.
	const musicDir = fileURLToPath(new URL("../music/", import.meta.url));
	app.route("/music", createMusicRoute(await loadMusicLibrary(musicDir)));

	// CORS: all catalog endpoints are public reads, no credentials. Allow any
	// origin in dev and explicit origins listed via CATALOG_ALLOWED_ORIGINS
	// (comma-separated) in production. The capacitor app and the web embed both
	// call this service from the browser.
	const allowedOrigins = (process.env.CATALOG_ALLOWED_ORIGINS ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	app.use(
		"*",
		cors({
			origin: (origin) => {
				if (process.env.NODE_ENV !== "production") return origin ?? "*";
				if (!origin) return "";
				return allowedOrigins.includes(origin) ? origin : "";
			},
			allowMethods: ["GET", "POST", "OPTIONS"],
			allowHeaders: ["Authorization", "Content-Type"],
			maxAge: 86400,
		}),
	);

	// Health first, no rate limit
	app.route("/health", healthRoute);

	// Covers get their own generous bucket — first paint of the landing-page
	// marquee or the app's Explore grid easily fires ~25 requests at once, which
	// would tip the 60/min API bucket into 429s. Mount before the shared limiter
	// so the two don't stack.
	app.use("/covers/*", coversRateLimit);
	app.route(
		"/covers",
		createCoversRoute(
			createCoverService(bookCoverUrl, coverStore, fetchCoverImage),
			createCoverService(
				webNovelCoverUrlOf,
				webCoverStore,
				createCoverFetcher(WEB_NOVEL_COVER_HOST_LIST),
			),
		),
	);

	// Image proxy shares the cover-image use case (web-novel search grids fire
	// 10–20 cover loads on first paint), so reuse the generous covers bucket
	// instead of the default 60/min API bucket.
	app.use("/proxy/image", coversRateLimit);

	// Word lookups get their own generous bucket for the same reason as covers:
	// a reader tapping unfamiliar words outpaces the 60/min API bucket. Mount
	// before the shared limiter so the two don't stack.
	app.use("/dictionary/*", dictRateLimit);
	app.route("/dictionary", dictionaryRoute);

	app.use("*", rateLimit);
	app.route("/search", searchRoute);
	app.route("/tags", tagsRoute);
	app.route("/genres", genresRoute);
	app.route("/languages", languagesRoute);
	app.route("/landing", landingRoute);
	app.route("/shelves", shelvesRoute);
	app.route("/stats", statsRoute);
	app.route("/books", booksRoute);
	app.route("/proxy", proxyRoute);
	app.route("/admin", adminRoute);

	serve({ fetch: app.fetch, port: env.PORT }, (info) => {
		console.log(`[catalog] listening on :${info.port}`);
	});
	void warmGenreCounts();

	// Background initial seed if empty
	const { rows } = await db.execute<{ count: number }>(
		sql`SELECT count(*)::int AS count FROM catalog_books`,
	);
	if ((rows[0]?.count ?? 0) === 0) {
		console.log("[catalog] empty DB, triggering initial seed in background");
		void runSync("all");
	} else {
		console.log(`[catalog] DB has ${rows[0]?.count} books, skipping initial seed`);
		cleanStoredTitles()
			.then(() => backfillDerivedColumns())
			.then(({ updated }) => {
				if (updated > 0) console.log(`[catalog] backfilled tags for ${updated} book(s)`);
			})
			.catch((err) => {
				console.error("[catalog] tag backfill failed:", err);
				captureException(err, { tags: { kind: "backfill" } });
			});
	}

	const crawl = crawlConfig(process.env);
	if (crawl.enabled) {
		const stopCrawler = new AbortController();
		process.once("SIGTERM", () => stopCrawler.abort());
		void runWordCountCrawler(crawl, stopCrawler.signal).catch((err) => {
			console.error("[word-count] crawler stopped:", err);
			captureException(err, { tags: { kind: "word-count" } });
		});
	}

	// Weekly cron: Sunday 03:00
	cron.schedule("0 3 * * 0", () => {
		console.log("[catalog] weekly sync triggered");
		void runSync("all");
	});
}

main().catch(async (err) => {
	console.error("[catalog] fatal startup error:", err);
	captureException(err, { tags: { kind: "startup" } });
	try {
		await flushErrorTracking();
	} catch (flushErr) {
		console.error("[catalog] failed to flush error tracking:", flushErr);
	}
	process.exit(1);
});
