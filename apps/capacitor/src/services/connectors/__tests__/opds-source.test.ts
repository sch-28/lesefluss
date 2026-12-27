import { afterEach, describe, expect, it, vi } from "vitest";
import {
	opdsHrefOf,
	opdsSource,
	opdsSourcePath,
	parseOpdsFeed,
	resolveInCatalog,
} from "../opds-source";
import type { StorageFile } from "../storage-source";
import { syncablePath } from "../storage-source";
import type { OpdsConfig } from "../types";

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

const NAV = "application/atom+xml;profile=opds-catalog;kind=navigation";
const ACQ = "application/atom+xml;profile=opds-catalog;kind=acquisition";

const komgaRoot = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>root</id><title>Komga OPDS catalog</title>
  <link rel="self" href="/opds/v1.2/catalog" type="${NAV}"/>
  <link rel="start" href="/opds/v1.2/catalog" type="${NAV}"/>
  <link rel="search" href="/opds/v1.2/search" type="application/opensearchdescription+xml"/>
  <entry><id>keepReading</id><title>Keep reading</title>
    <link rel="subsection" href="/opds/v1.2/books/ondeck" type="${ACQ}"/></entry>
  <entry><id>allSeries</id><title>All series</title>
    <link rel="subsection" href="/opds/v1.2/series" type="${NAV}"/></entry>
  <entry><id>elsewhere</id><title>Elsewhere</title>
    <link rel="subsection" href="https://evil.example/feed" type="${NAV}"/></entry>
</feed>`;

const komgaSeries = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>series-0A</id><title>Saga</title>
  <link rel="next" href="/opds/v1.2/series/0A?page=1" type="${ACQ}"/>
  <entry><id>book-2</id><title>Saga 002</title>
    <link rel="http://opds-spec.org/image" href="/opds/v1.2/books/2/thumbnail" type="image/jpeg"/>
    <link rel="http://opds-spec.org/acquisition" href="/opds/v1.2/books/2/file/Saga%20002.cbz" type="application/zip" length="48234567"/>
    <link rel="http://vaemendis.net/opds-pse/stream" href="/opds/v1.2/books/2/pages/{pageNumber}" type="image/jpeg"/>
  </entry>
  <entry><id>book-1</id><title>Saga 001</title>
    <link rel="http://opds-spec.org/acquisition" href="/opds/v1.2/books/1/file" type="application/zip"/>
  </entry>
  <entry><id>book-3</id><title>Saga Artbook</title>
    <link rel="http://opds-spec.org/acquisition" href="/opds/v1.2/books/3/file" type="image/vnd.djvu"/>
  </entry>
  <entry><id>book-4</id><title>Saga Extra</title>
    <link rel="http://opds-spec.org/acquisition" href="https://cdn.other.example/4.epub" type="application/epub+zip"/>
  </entry>
</feed>`;

const kavitaSeries = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>series-3</id><title>The Expanse</title>
  <link rel="self" type="${ACQ}" href="/api/opds/${KAVITA_KEY}/series/3"/>
  <link rel="search" type="application/opensearchdescription+xml" href="/api/opds/${KAVITA_KEY}/search"/>
  <entry><id>9</id><title>Leviathan Wakes</title>
    <link rel="http://opds-spec.org/acquisition/open-access" type="application/epub+zip"
      href="/api/opds/${KAVITA_KEY}/series/3/volume/4/chapter/9/download/Leviathan%20Wakes.epub" length="1200000"/>
  </entry>
  <entry><id>10</id><title>Caliban's War</title>
    <link rel="http://opds-spec.org/acquisition/open-access" type="application/pdf"
      href="/api/opds/${KAVITA_KEY}/series/3/volume/5/chapter/10/download/Calibans%20War.pdf"/>
  </entry>
</feed>`;

afterEach(() => vi.unstubAllGlobals());

describe("OPDS feeds", () => {
	it("reads a Komga root: sub-feeds as folders, another origin's feed dropped", () => {
		const feed = parseOpdsFeed(komgaRoot, false, komga.catalogUrl, komga);
		expect(feed.title).toBe("Komga OPDS catalog");
		expect(feed.entries).toEqual([
			{
				kind: "folder",
				key: "keepReading",
				name: "Keep reading",
				location: "https://komga.example/opds/v1.2/books/ondeck",
			},
			{
				kind: "folder",
				key: "allSeries",
				name: "All series",
				location: "https://komga.example/opds/v1.2/series",
			},
		]);
		expect(feed.search?.href).toBe("/opds/v1.2/search");
	});

	it("takes a folder's entry count from the feed's thr:count, when it gives a sound one (LESE-363)", () => {
		const counted = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:thr="http://purl.org/syndication/thread/1.0">
  <id>root</id><title>Counted</title>
  <entry><id>a</id><title>A</title>
    <link rel="subsection" href="/opds/v1.2/a" type="${NAV}" thr:count="42"/></entry>
  <entry><id>b</id><title>B</title>
    <link rel="subsection" href="/opds/v1.2/b" type="${NAV}" thr:count="-1"/></entry>
  <entry><id>c</id><title>C</title>
    <link rel="subsection" href="/opds/v1.2/c" type="${NAV}"/></entry>
</feed>`;
		const feed = parseOpdsFeed(counted, false, komga.catalogUrl, komga);
		expect(feed.entries.map((e) => (e.kind === "folder" ? e.count : null))).toEqual([
			42,
			undefined,
			undefined,
		]);
	});

	it("reads a Komga series in catalog order, with sizes, the next page and the reason a book can't be imported", () => {
		const feedUrl = "https://komga.example/opds/v1.2/series/0A";
		const feed = parseOpdsFeed(komgaSeries, false, feedUrl, komga);
		expect(feed.next).toBe("https://komga.example/opds/v1.2/series/0A?page=1");
		const [two, one, djvu, offOrigin] = feed.entries as StorageFile[];
		expect(two).toMatchObject({
			name: "Saga 002.cbz",
			size: 48234567,
			href: "https://komga.example/opds/v1.2/books/2/file/Saga%20002.cbz",
			sourcePath: "/opds/v1.2/books/2/file/Saga%20002.cbz#book-2",
		});
		expect(two.unavailable).toBeUndefined();
		expect(one).toMatchObject({ name: "Saga 001.cbz", size: null });
		expect(djvu.unavailable).toBe("No format this app reads (DJVU)");
		expect(offOrigin.unavailable).toBe("The file is served from another address");
	});

	it("offers FB2, DOCX and Kindle books by their MIME type, preferring FB2 over Kindle (LESE-293)", () => {
		const acquire = (type: string, file: string) =>
			`<link rel="http://opds-spec.org/acquisition" href="/opds/v1.2/books/${file}" type="${type}"/>`;
		const feed = parseOpdsFeed(
			`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>formats</id><title>Formats</title>
  <entry><id>b-fb2</id><title>Tale</title>${acquire("application/x-fictionbook+xml", "1/file")}</entry>
  <entry><id>b-fbz</id><title>Zipped Tale</title>${acquire("application/fb2+zip", "2/file")}</entry>
  <entry><id>b-docx</id><title>Notes</title>${acquire("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "3/file")}</entry>
  <entry><id>b-mobi</id><title>Old Kindle</title>${acquire("application/x-mobipocket-ebook", "4/file")}</entry>
  <entry><id>b-azw3</id><title>New Kindle</title>${acquire("application/vnd.amazon.mobi8-ebook", "5/file")}</entry>
  <entry><id>b-both</id><title>Both</title>${acquire("application/vnd.amazon.ebook", "6/a")}${acquire("application/x-fictionbook+xml", "6/b")}</entry>
</feed>`,
			false,
			"https://komga.example/opds/v1.2/formats",
			komga,
		);
		const files = feed.entries as StorageFile[];
		expect(files.map((f) => [f.name, f.unavailable])).toEqual([
			["Tale.fb2", undefined],
			["Zipped Tale.fbz", undefined],
			["Notes.docx", undefined],
			["Old Kindle.mobi", undefined],
			["New Kindle.azw3", undefined],
			["Both.fb2", undefined],
		]);
		expect(files[5].href).toBe("https://komga.example/opds/v1.2/books/6/b");
	});

	it("keeps a Kavita API key out of the path the book remembers", () => {
		const feedUrl = `${kavita.catalogUrl}/series/3`;
		const feed = parseOpdsFeed(kavitaSeries, false, feedUrl, kavita);
		const [first, second] = feed.entries as StorageFile[];
		expect(first.name).toBe("Leviathan Wakes.epub");
		expect(first.sourcePath).toBe("series/3/volume/4/chapter/9/download/Leviathan%20Wakes.epub#9");
		expect(second.name).toBe("Caliban's War.pdf");
		for (const f of [first, second]) expect(f.sourcePath).not.toContain(KAVITA_KEY);
	});

	it("turns a remembered path back into the file's address without a listing", () => {
		const komgaFile = "https://komga.example/opds/v1.2/books/2/file/Saga%20002.cbz";
		expect(opdsHrefOf(opdsSourcePath("book-2", komgaFile, komga), komga)).toBe(komgaFile);
		const kavitaFile = `${kavita.catalogUrl}/series/3/download/a.epub?x=1`;
		expect(opdsHrefOf(opdsSourcePath("9", kavitaFile, kavita), kavita)).toBe(kavitaFile);
		expect(opdsHrefOf("#x", kavita)).toBeNull();
		expect(opdsHrefOf("", kavita)).toBeNull();
	});

	it("keeps an entry id that is a URL, and a path that merely contains a short password", () => {
		const href = "https://komga.example/opds/v1.2/books/1/file";
		const path = opdsSourcePath("https://komga.example/id/1", href, komga);
		expect(path).toBe("/opds/v1.2/books/1/file#https%3A%2F%2Fkomga.example%2Fid%2F1");
		expect(syncablePath(path)).toBe(path);
		const short = { ...komga, password: "comic" };
		expect(opdsSourcePath("1", "https://komga.example/opds/comic/1", short)).toBe(
			"/opds/comic/1#1",
		);
	});

	it("drops a path that would still hold a secret", () => {
		const path = opdsSourcePath(
			"x",
			`https://kavita.example/other/${KAVITA_KEY}/file.epub`,
			kavita,
		);
		expect(path).toBe("#x");
		expect(opdsSourcePath(`urn:${KAVITA_KEY}`, `${kavita.catalogUrl}/f.epub`, kavita)).toBe("");
		const encoded = { ...kavita, catalogUrl: "https://k.example/opds?apiKey=abc%2Fdefghijklmnopq" };
		expect(opdsSourcePath("1", "https://k.example/f?apiKey=abc%2Fdefghijklmnopq", encoded)).toBe(
			"#1",
		);
	});

	it("refuses a DOCTYPE, a cut-off body and a feed that nests too deep", () => {
		const doctype = `<!DOCTYPE feed [<!ENTITY x "y">]><feed xmlns="http://www.w3.org/2005/Atom"/>`;
		expect(() => parseOpdsFeed(doctype, false, komga.catalogUrl, komga)).toThrow(
			"SOURCE_BAD_ANSWER",
		);
		expect(() => parseOpdsFeed(komgaRoot, true, komga.catalogUrl, komga)).toThrow(
			"SOURCE_ANSWER_TOO_LARGE",
		);
		const deep = `<feed>${"<a>".repeat(40)}${"</a>".repeat(40)}</feed>`;
		expect(() => parseOpdsFeed(deep, false, komga.catalogUrl, komga)).toThrow("SOURCE_BAD_ANSWER");
	});

	it("resolves links only inside the catalog's origin, over http(s), without userinfo", () => {
		const base = komga.catalogUrl;
		expect(resolveInCatalog("/opds/x#frag", base, base)).toBe("https://komga.example/opds/x");
		expect(resolveInCatalog("https://evil.example/x", base, base)).toBeNull();
		expect(resolveInCatalog("//evil.example/x", base, base)).toBeNull();
		expect(resolveInCatalog("http://komga.example/x", base, base)).toBeNull();
		expect(resolveInCatalog("https://u:p@komga.example/x", base, base)).toBeNull();
		expect(resolveInCatalog("javascript:alert(1)", base, base)).toBeNull();
		expect(resolveInCatalog("komga-app://open", base, base)).toBeNull();
		expect(resolveInCatalog("file:///etc/passwd", base, base)).toBeNull();
	});
});

describe("an OPDS source", () => {
	function stubFetch(routes: Record<string, () => Response>) {
		const fetch = vi.fn(async (input: string, _init?: RequestInit) => {
			const route = routes[input];
			if (!route) return new Response("", { status: 404 });
			return route();
		});
		vi.stubGlobal("fetch", fetch);
		return fetch;
	}

	it("lists with the login and fills the OpenSearch template for a search", async () => {
		const fetch = stubFetch({
			[komga.catalogUrl]: () => new Response(komgaRoot, { status: 200 }),
			"https://komga.example/opds/v1.2/search": () =>
				new Response(
					`<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><Url type="application/atom+xml;profile=opds-catalog" template="/opds/v1.2/books?search={searchTerms}"/></OpenSearchDescription>`,
					{ status: 200 },
				),
		});
		const source = opdsSource("c1", komga);
		await source.list(source.root);
		const [, init] = fetch.mock.calls[0];
		expect(init?.method).toBe("GET");
		expect((init?.headers as Record<string, string>).authorization).toMatch(/^Basic /);
		await expect(source.searchLocation("saga & more")).resolves.toBe(
			"https://komga.example/opds/v1.2/books?search=saga%20%26%20more",
		);
	});

	it("says a login is needed, or was turned down", async () => {
		stubFetch({ [kavita.catalogUrl]: () => new Response("", { status: 401 }) });
		await expect(opdsSource("c1", kavita).list(kavita.catalogUrl)).rejects.toThrow(
			"SOURCE_LOGIN_NEEDED",
		);
		stubFetch({ [komga.catalogUrl]: () => new Response("", { status: 401 }) });
		await expect(opdsSource("c1", komga).list(komga.catalogUrl)).rejects.toThrow(
			"SOURCE_LOGIN_REJECTED",
		);
	});

	it("says the catalog is unreachable when the network fails", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Promise.reject(new TypeError(`Failed ${kavita.catalogUrl}`))),
		);
		const err = await opdsSource("c1", kavita)
			.list(kavita.catalogUrl)
			.catch((e: Error) => e);
		expect((err as Error).message).toBe("SOURCE_UNREACHABLE");
	});

	it("says a file the catalog no longer has is gone, and leaves any other size unknown (LESE-368.7)", async () => {
		const href = "https://komga.example/opds/v1.2/books/1/file";
		const file = { kind: "file", key: href, name: "a.cbz", size: null, href } as StorageFile;
		const source = opdsSource("c1", komga);
		stubFetch({ [href]: () => new Response("", { status: 404 }) });
		await expect(source.sizeOf(file)).rejects.toThrow("SOURCE_NOT_FOUND");
		stubFetch({ [href]: () => new Response("", { status: 410 }) });
		await expect(source.sizeOf(file)).rejects.toThrow("SOURCE_NOT_FOUND");
		stubFetch({ [href]: () => new Response("", { status: 405 }) });
		await expect(source.sizeOf(file)).resolves.toBeNull();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Promise.reject(new TypeError("offline"))),
		);
		await expect(source.sizeOf(file)).resolves.toBeNull();
	});

	it("refuses a location outside the catalog before sending anything", async () => {
		const fetch = stubFetch({});
		await expect(opdsSource("c1", komga).list("https://evil.example/feed")).rejects.toThrow(
			"SOURCE_REFUSED",
		);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("a watched OPDS folder (LESE-270.6)", () => {
	it("keeps a feed as a catalog path and finds it again", () => {
		const source = opdsSource("c1", komga);
		const path = source.folderPath("https://komga.example/opds/v1.2/series/7");
		expect(path).not.toBeNull();
		expect(path).not.toContain("komga.example");
		expect(source.folderAt(path as string)).toBe("https://komga.example/opds/v1.2/series/7");
	});

	it("keeps no path for the catalog root, and never the API key in a kept path", () => {
		expect(opdsSource("c1", komga).folderPath(komga.catalogUrl)).toBeNull();
		const source = opdsSource("c1", kavita);
		const path = source.folderPath(`https://kavita.example/api/opds/${KAVITA_KEY}/series/3`);
		expect(path).not.toBeNull();
		expect(path).not.toContain(KAVITA_KEY);
		expect(source.folderAt(path as string)).toContain(`${KAVITA_KEY}/series/3`);
	});
});

describe("whole-file hashes outside Android (LESE-425)", () => {
	it("are not offered: the JS ranged read fingerprints the file", () => {
		expect(opdsSource("c1", komga).hashFile).toBeUndefined();
	});
});
