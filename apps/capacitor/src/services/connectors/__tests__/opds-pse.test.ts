import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BytesAnswer, BytesRequest } from "../connector-http";
import type { OpdsConfig } from "../types";

const http = vi.hoisted(() => ({
	reads: [] as BytesRequest[],
	answer: null as null | ((req: BytesRequest) => BytesAnswer),
}));
vi.mock("../connector-http", async (original) => ({
	...(await original<typeof import("../connector-http")>()),
	connectorReadBytes: async (req: BytesRequest) => {
		http.reads.push(req);
		if (!http.answer) throw new Error("no answer set");
		return http.answer(req);
	},
}));

const { opdsHrefOf, opdsSource, parseOpdsFeed, pseOfSourcePath } = await import("../opds-source");

const komga: OpdsConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example/opds/v1.2/catalog",
	username: "jan",
	password: "hunter2-long",
	plainHttpConfirmed: false,
};

const KAVITA_KEY = "a1b2c3d4-e5f6-4711-8899-aabbccddeeff";
const kavita: OpdsConfig = {
	kind: "opds",
	catalogUrl: `https://kavita.example/api/opds/${KAVITA_KEY}`,
	username: "",
	password: "",
	plainHttpConfirmed: false,
};

const feedWith = (pseLink: string) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:pse="http://vaemendis.net/opds-pse/ns">
  <id>series</id><title>Saga</title>
  <entry><id>book-2</id><title>Saga 002</title>
    <link rel="http://opds-spec.org/acquisition" href="/opds/v1.2/books/2/file" type="application/zip"/>
    ${pseLink}
  </entry>
</feed>`;

const pse = (href: string, count: string) =>
	`<link rel="http://vaemendis.net/opds-pse/stream" href="${href}" type="image/jpeg" pse:count="${count}"/>`;

const fileOf = (body: string, config = komga, feedUrl = komga.catalogUrl) => {
	const [entry] = parseOpdsFeed(body, false, feedUrl, config).entries;
	if (entry?.kind !== "file") throw new Error("no file");
	return entry;
};

const ok = (bytes: Uint8Array, overflow = false): BytesAnswer => ({
	status: 200,
	contentRange: null,
	bytes,
	overflow,
	body: "",
});

beforeEach(() => {
	http.reads = [];
	http.answer = null;
});

describe("an OPDS-PSE page stream in the feed (LESE-270.8)", () => {
	it("keeps the page count and template with the file, and the file's address still reads back", () => {
		const file = fileOf(
			feedWith(pse("/opds/v1.2/books/2/pages/{pageNumber}?zero_based=true", "24")),
		);
		expect(pseOfSourcePath(file.sourcePath)).toEqual({
			count: 24,
			template: "/opds/v1.2/books/2/pages/{pageNumber}?zero_based=true",
		});
		expect(opdsHrefOf(file.sourcePath, komga)).toBe("https://komga.example/opds/v1.2/books/2/file");
	});

	it("drops a stream with a bad count, a bad template or another origin", () => {
		for (const link of [
			pse("/p/{pageNumber}", "0"),
			pse("/p/{pageNumber}", "-3"),
			pse("/p/{pageNumber}", "2.5"),
			pse("/p/{pageNumber}", String(ZIP_LIMITS.entries + 1)),
			pse("/p/{pageNumber}", "many"),
			pse("/p/page", "4"),
			pse("/p/{pageNumber}/{pageNumber}", "4"),
			pse("/p/{pageNumber}?w={maxWidth}&s={secret}", "4"),
			pse("https://evil.example/p/{pageNumber}", "4"),
			pse("javascript:{pageNumber}", "4"),
			`<link rel="http://vaemendis.net/opds-pse/stream" href="/p/{pageNumber}"/>`,
		]) {
			expect(pseOfSourcePath(fileOf(feedWith(link)).sourcePath)).toBeNull();
		}
	});

	it("keeps a Kavita API key out of the template", () => {
		const file = fileOf(
			feedWith(
				pse(`/api/opds/${KAVITA_KEY}/image?chapterId=7&amp;pageNumber={pageNumber}`, "12"),
			).replace("/opds/v1.2/books/2/file", `/api/opds/${KAVITA_KEY}/download/7`),
			kavita,
			kavita.catalogUrl,
		);
		expect(file.sourcePath).not.toContain(KAVITA_KEY);
		expect(pseOfSourcePath(file.sourcePath)).toEqual({
			count: 12,
			template: "image?chapterId=7&pageNumber={pageNumber}",
		});
	});

	it("checks a synced path again before following it", () => {
		expect(pseOfSourcePath("x#id#pse=99999.%2Fp%2F%7BpageNumber%7D")).toBeNull();
		expect(pseOfSourcePath("x#id#pse=3.%2Fp%2Fpage")).toBeNull();
		expect(pseOfSourcePath("x#id#pse=3.%E0%A4%A")).toBeNull();
		expect(pseOfSourcePath("x#id")).toBeNull();
		expect(pseOfSourcePath("x#id#pse=3.%2Fp%2F%7BpageNumber%7D")).toEqual({
			count: 3,
			template: "/p/{pageNumber}",
		});
	});
});

describe("reading a page from the stream", () => {
	const stream = () => {
		const path = "books/2/file#book-2#pse=3.%2Fp%2F%7BpageNumber%7D%3Fw%3D%7BmaxWidth%7D";
		const pages = opdsSource("c1", komga).pageStream?.(path);
		if (!pages) throw new Error("no stream");
		return pages;
	};

	it("asks for one page, whole, in the catalog, with the login, read-only", async () => {
		const png = pngHeader(800, 1200);
		http.answer = () => ok(png);
		expect(await stream().readPage(2)).toBe(png);
		expect(http.reads).toHaveLength(1);
		const [req] = http.reads;
		expect(req.url).toBe("https://komga.example/p/2?w=2560");
		expect(req.range).toBeNull();
		expect(req.maxBytes).toBe(ZIP_LIMITS.entryBytes);
		expect(req.headers).toMatchObject({ accept: "image/*", authorization: expect.any(String) });
	});

	it("never asks for a page past the stream's count", async () => {
		await expect(stream().readPage(3)).rejects.toThrow("PAGE_NOT_IN_STREAM");
		await expect(stream().readPage(-1)).rejects.toThrow("PAGE_NOT_IN_STREAM");
		await expect(stream().readPage(1.5)).rejects.toThrow("PAGE_NOT_IN_STREAM");
		expect(http.reads).toHaveLength(0);
	});

	it("refuses an oversized page, a page that is not a picture, and a failed answer", async () => {
		http.answer = () => ok(pngHeader(10, 10), true);
		await expect(stream().readPage(0)).rejects.toThrow("COMIC_PAGE_TOO_LARGE");
		http.answer = () => ok(new TextEncoder().encode("<html>login</html>"));
		await expect(stream().readPage(0)).rejects.toThrow("COMIC_PAGE_NOT_IMAGE");
		http.answer = () => ({ ...ok(new Uint8Array(0)), status: 404 });
		await expect(stream().readPage(0)).rejects.toThrow("SOURCE_NOT_FOUND");
		http.answer = () => ({ ...ok(pngHeader(10, 10)), status: 206 });
		await expect(stream().readPage(0)).rejects.toThrow("SOURCE_BAD_ANSWER");
	});

	it("refuses a synced template that leaves the catalog, before any request", async () => {
		http.answer = () => ok(pngHeader(10, 10));
		const streamOf = (template: string) =>
			opdsSource("c1", komga).pageStream?.(
				`books/2/file#book-2#pse=3.${encodeURIComponent(template)}`,
			);
		for (const template of ["//evil.example/p/{pageNumber}", "/\\evil.example/p/{pageNumber}"]) {
			const pages = streamOf(template);
			if (pages) await expect(pages.readPage(0)).rejects.toThrow("SOURCE_REFUSED");
		}
		expect(http.reads).toHaveLength(0);
		// A relative path that looks absolute stays under the catalog address.
		await streamOf("https://evil.example/p/{pageNumber}")?.readPage(0);
		expect(http.reads.map((req) => new URL(req.url).origin)).toEqual(["https://komga.example"]);
	});

	it("is absent for a file without a stream", () => {
		expect(opdsSource("c1", komga).pageStream?.("books/2/file#book-2")).toBeNull();
	});
});
