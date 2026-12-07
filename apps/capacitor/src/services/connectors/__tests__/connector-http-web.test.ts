import { MAX_BODY_CHARS, MAX_TEXT_BYTES } from "@lesefluss/core/connectors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectorReadBytes, connectorRequest } from "../connector-http";

afterEach(() => vi.unstubAllGlobals());

function answer(status: number, chunks: Uint8Array[], headers: Record<string, string> = {}) {
	const pulled = { count: 0, cancelled: false };
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			const next = chunks[pulled.count++];
			if (next) controller.enqueue(next);
			else controller.close();
		},
		cancel() {
			pulled.cancelled = true;
		},
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(body, { status, headers })),
	);
	return pulled;
}

const read = (maxBytes: number, range: { offset: number; length: number } | null = null) =>
	connectorReadBytes({
		url: "https://s3.test/b/a.cbz",
		headers: {},
		connection: { id: "c1" },
		plainHttpHost: null,
		range,
		maxBytes,
	});

describe("reading bytes in the browser", () => {
	it("keeps no more than it may, whatever the storage sends, and says more came", async () => {
		answer(206, [new Uint8Array(6).fill(1), new Uint8Array(6).fill(2)], {
			"content-range": "bytes 0-7/100",
		});
		const got = await read(8, { offset: 0, length: 8 });
		expect(got.bytes).toEqual(new Uint8Array([1, 1, 1, 1, 1, 1, 2, 2]));
		expect(got.overflow).toBe(true);
	});

	it("keeps none of a whole file sent for a range, and stops its download", async () => {
		const pulled = answer(200, [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)]);
		const got = await read(4, { offset: 0, length: 4 });
		expect(got.status).toBe(200);
		expect(got.bytes.byteLength).toBe(0);
		expect(pulled.cancelled).toBe(true);
	});

	it("keeps only the start of a large error answer", async () => {
		const chunk = new TextEncoder().encode("x".repeat(48 * 1024));
		const pulled = answer(500, [chunk, chunk, chunk, chunk]);
		const got = await read(4, { offset: 0, length: 4 });
		expect(got.status).toBe(500);
		expect(got.body.length).toBe(64 * 1024);
		expect(pulled.count).toBeLessThan(4);
	});

	it("names a body that broke off a network failure", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						new ReadableStream({
							pull(controller) {
								controller.error(new Error("reset"));
							},
						}),
						{ status: 206, headers: { "content-range": "bytes 0-3/10" } },
					),
			),
		);
		await expect(read(4, { offset: 0, length: 4 })).rejects.toMatchObject({ kind: "network" });
	});
});

describe("a listing or feed in the browser (LESE-335)", () => {
	const list = () =>
		connectorRequest({
			url: "https://s3.test/b/?list-type=2",
			method: "GET",
			headers: {},
			connection: { id: "c1" },
			plainHttpHost: null,
		});

	it("reads no further than the cap and says the answer was cut", async () => {
		const chunk = new TextEncoder().encode("x".repeat(1024 * 1024));
		const pulled = answer(
			200,
			Array.from({ length: 8 }, () => chunk),
		);
		const got = await list();
		expect(got.truncated).toBe(true);
		expect(got.body.length).toBe(MAX_BODY_CHARS);
		expect(pulled.count).toBeLessThanOrEqual(Math.ceil(MAX_TEXT_BYTES / chunk.byteLength) + 1);
		expect(pulled.cancelled).toBe(true);
	});

	it("keeps an answer under the cap whole", async () => {
		answer(200, [new TextEncoder().encode("<ListBucketResult/>")]);
		const got = await list();
		expect(got.truncated).toBe(false);
		expect(got.body).toBe("<ListBucketResult/>");
	});
});
