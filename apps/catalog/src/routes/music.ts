import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { MusicLibrary } from "../lib/music-library.js";
import { createRateLimit, trustedClientIp } from "../middleware/rate-limit.js";

const REQUESTS_PER_MINUTE = 30;

/**
 * Piano pieces by content hash. Any origin may read them: self-hosted web apps are not in
 * CATALOG_ALLOWED_ORIGINS. Mount it before the app-wide CORS and rate limit, which would
 * overwrite and stack with these.
 */
export function createMusicRoute(library: MusicLibrary) {
	return new Hono<{ Bindings: HttpBindings }>()
		.use("*", cors({ origin: "*", allowMethods: ["GET"], maxAge: 86400 }))
		.use(
			"*",
			createRateLimit({
				capacity: REQUESTS_PER_MINUTE,
				windowMs: 60_000,
				keyPrefix: "music:",
				clientKey: trustedClientIp,
			}),
		)
		.get("/index.json", (c) => {
			c.header("Cache-Control", "no-store");
			return c.json({ files: [...library.files.keys()], withdrawn: library.withdrawnIds });
		})
		.get("/:file", (c) => {
			const hash = /^([0-9a-f]{64})\.mp3$/.exec(c.req.param("file"))?.[1];
			const file = hash && library.files.get(hash);
			if (!file) {
				// The file may come with the next deploy.
				c.header("Cache-Control", "no-store");
				return c.json({ error: "not found" }, 404);
			}
			const headers = {
				"Content-Type": "audio/mpeg",
				"Content-Length": String(file.bytes),
				"Cache-Control": "public, max-age=31536000, immutable",
				"X-Content-Type-Options": "nosniff",
			};
			if (c.req.method === "HEAD") return c.body(null, 200, headers);
			return c.body(Readable.toWeb(createReadStream(file.path)) as ReadableStream, 200, headers);
		});
}
