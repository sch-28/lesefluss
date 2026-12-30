import { describe, expect, it } from "vitest";
import type { CoverResult } from "../../lib/cover-cache.js";
import { createCoversRoute } from "../covers.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function routeAnswering(result: CoverResult) {
	const asked: string[] = [];
	const route = createCoversRoute({
		get: async (bookId) => {
			asked.push(bookId);
			return result;
		},
	});
	return { asked, route };
}

describe("GET /covers/:source/:rest", () => {
	it("serves a cover with long-lived cache headers", async () => {
		const { asked, route } = routeAnswering({
			kind: "cover",
			cover: { contentType: "image/jpeg", bytes: JPEG },
		});

		const res = await route.request("/gutenberg/84");

		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/jpeg");
		expect(res.headers.get("content-length")).toBe(String(JPEG.byteLength));
		expect(res.headers.get("cache-control")).toBe("public, max-age=604800");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
		expect(asked).toEqual(["gutenberg:84"]);
	});

	it("decodes a Standard Ebooks slug into the book id", async () => {
		const { asked, route } = routeAnswering({ kind: "no-cover" });

		await route.request(`/se/${encodeURIComponent("mary-shelley/frankenstein")}`);

		expect(asked).toEqual(["se:mary-shelley/frankenstein"]);
	});

	it("answers an upstream failure with 502 that nothing may cache", async () => {
		const { route } = routeAnswering({ kind: "upstream-failed" });

		const res = await route.request("/gutenberg/84");

		expect(res.status).toBe(502);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(await res.json()).toEqual({ error: "upstream failed" });
	});

	it("answers 404 for a book without a cover", async () => {
		const { route } = routeAnswering({ kind: "no-cover" });

		expect((await route.request("/gutenberg/84")).status).toBe(404);
	});

	it("rejects an unknown source and a malformed id without a lookup", async () => {
		const { asked, route } = routeAnswering({ kind: "no-cover" });

		expect((await route.request("/amazon/84")).status).toBe(400);
		expect((await route.request("/gutenberg/%E0%A4%A")).status).toBe(400);
		expect(asked).toEqual([]);
	});
});

describe("GET /covers/web/:provider", () => {
	const RR_COVER = "https://www.royalroadcdn.com/public/covers-full/1-a.jpg";

	function webRoute(result: CoverResult) {
		const asked: string[] = [];
		const catalogAsked: string[] = [];
		const route = createCoversRoute(
			{
				get: async (id) => {
					catalogAsked.push(id);
					return { kind: "no-cover" };
				},
			},
			{
				get: async (id) => {
					asked.push(id);
					return result;
				},
			},
		);
		return { route, asked, catalogAsked };
	}

	it("serves an allow-listed provider's cover from the web cover cache", async () => {
		const { route, asked, catalogAsked } = webRoute({
			kind: "cover",
			cover: { contentType: "image/jpeg", bytes: JPEG },
		});

		const res = await route.request(`/web/royalroad?url=${encodeURIComponent(RR_COVER)}`);

		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toBe("public, max-age=604800");
		expect(asked).toEqual([`web:royalroad:${RR_COVER}`]);
		expect(catalogAsked).toEqual([]);
	});

	it("refuses an unknown provider and a URL off the provider's hosts without a lookup", async () => {
		const { route, asked } = webRoute({ kind: "no-cover" });

		for (const path of [
			`/web/ao3?url=${encodeURIComponent(RR_COVER)}`,
			`/web/royalroad?url=${encodeURIComponent("https://evil.test/a.jpg")}`,
			`/web/royalroad?url=${encodeURIComponent("http://169.254.169.254/latest")}`,
			"/web/royalroad",
		]) {
			expect((await route.request(path)).status).toBe(400);
		}
		expect(asked).toEqual([]);
	});

	it("answers an upstream failure with 502 that nothing may cache", async () => {
		const { route } = webRoute({ kind: "upstream-failed" });

		const res = await route.request(`/web/royalroad?url=${encodeURIComponent(RR_COVER)}`);

		expect(res.status).toBe(502);
		expect(res.headers.get("cache-control")).toBe("no-store");
	});
});
