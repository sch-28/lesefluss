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
