import { Hono } from "hono";
import type { CoverService } from "../lib/cover-cache.js";

const VALID_SOURCES = new Set(["gutenberg", "se"]);

/**
 * Cover proxy. URL path: /covers/:source/:rest — :rest captures the source-specific id
 * (slug for SE, numeric id for Gutenberg). Covers come from the server-side cache
 * (lib/cover-cache.ts), so a cover fetched once survives an upstream outage.
 */
export function createCoversRoute(covers: CoverService) {
	return new Hono().get("/:source/:rest{.+}", async (c) => {
		const source = c.req.param("source");
		const rest = c.req.param("rest");
		if (!source || !rest) return c.json({ error: "missing id" }, 400);
		if (!VALID_SOURCES.has(source)) return c.json({ error: "unknown source" }, 400);

		let sourceId: string;
		try {
			sourceId = decodeURIComponent(rest);
		} catch {
			return c.json({ error: "invalid id" }, 400);
		}
		const result = await covers.get(`${source}:${sourceId}`);

		if (result.kind === "no-cover") return c.json({ error: "no cover" }, 404);
		if (result.kind === "upstream-failed") {
			// Clients and CDNs must not hold on to the failure; the next request retries.
			c.header("Cache-Control", "no-store");
			return c.json({ error: "upstream failed" }, 502);
		}

		const { contentType, bytes } = result.cover;
		return c.body(bytes, 200, {
			"Content-Type": contentType,
			"Content-Length": String(bytes.byteLength),
			"Cache-Control": "public, max-age=604800",
			"X-Content-Type-Options": "nosniff",
		});
	});
}
