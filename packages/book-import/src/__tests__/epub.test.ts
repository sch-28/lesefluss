import { describe, expect, it } from "vitest";
import { epubParser, readEpubMetadata } from "../parsers/epub";
import { buildEpub, type FixtureCoverKind } from "../test-fixtures/build-epub";
import { utf8ByteLength } from "../utils/encoding";

async function parse(bytes: ArrayBuffer) {
	return epubParser.parse({ kind: "bytes", bytes, fileName: "test.epub" });
}

describe("epub description (LESE-432.11)", () => {
	// happy-dom finds no `dc:` element by namespace, so epubjs's result is given here.
	const bookWith = (description?: string) =>
		({ packaging: { metadata: { description } } }) as unknown as Parameters<
			typeof readEpubMetadata
		>[0];

	it("keeps the book's own description, its markup taken out", () => {
		const { description } = readEpubMetadata(bookWith("<p>A <b>long</b> war.</p>"), "a.epub");
		expect(description).toBe("A long war.");
		expect(readEpubMetadata(bookWith(), "a.epub").description).toBeNull();
	});
});

describe("epub cover extraction", () => {
	const chapters = [{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Hi.</p>" }];

	for (const kind of [
		"epub3-property",
		"epub2-meta",
		"named-only",
		"xhtml-wrapper",
	] satisfies FixtureCoverKind[]) {
		it(`extracts the cover declared via ${kind}`, async () => {
			const bytes = await buildEpub({ chapters, cover: kind });
			const r = await parse(bytes);
			expect(r.coverImage).toMatch(/^data:image\//);
		});
	}

	it("returns null when no cover is declared", async () => {
		const bytes = await buildEpub({ chapters });
		const r = await parse(bytes);
		expect(r.coverImage).toBeNull();
	});
});

describe("epubParser", () => {
	it("joins spine sections with \\n\\n and reports epub format", async () => {
		const bytes = await buildEpub({
			title: "My Book",
			creator: "Alice",
			chapters: [
				{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Hello.</p>" },
				{ id: "c2", href: "c2.xhtml", title: "Two", body: "<p>World.</p>" },
			],
		});
		const r = await parse(bytes);
		expect(r.fileFormat).toBe("epub");
		expect(r.content).toBe("# One\n\nHello.\n\n# Two\n\nWorld.");
	});

	it("emits chapter markers for a flat NCX", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Alpha.</p>" },
				{ id: "c2", href: "c2.xhtml", title: "Two", body: "<p>Beta.</p>" },
			],
		});
		const r = await parse(bytes);
		expect(r.chapters?.map((c) => c.title)).toEqual(["One", "Two"]);
		expect(r.chapters?.[0].startByte).toBe(0);
		// Second chapter starts after the first section, whose text now carries the
		// injected "# One\n\n" heading.
		expect(r.chapters?.[1].startByte).toBe(utf8ByteLength("# One\n\nAlpha.") + 2);
	});

	it("injects the TOC title as a heading when the chapter title is an image", async () => {
		// Morning Star encodes chapter titles as <img alt> with no <h1>-<h6>, so the
		// reader rendered no header after a TOC jump. The TOC label fills the gap.
		const bytes = await buildEpub({
			chapters: [
				{
					id: "c1",
					href: "c1.xhtml",
					body: '<div class="figure_heading"><img alt="1 Only the Dark" src="../images/ch1.jpg"/></div><p>Deep in darkness.</p>',
				},
			],
			navPoints: [{ label: "Chapter 1: Only the Dark", href: "c1.xhtml" }],
		});
		const r = await parse(bytes);
		expect(r.content).toBe("# Chapter 1: Only the Dark\n\nDeep in darkness.");
		expect(r.chapters?.[0]).toMatchObject({ title: "Chapter 1: Only the Dark", startByte: 0 });
	});

	it("does not double-inject when the chapter already has a heading tag", async () => {
		const bytes = await buildEpub({
			chapters: [{ id: "c1", href: "c1.xhtml", body: "<h1>Real Heading</h1><p>Body.</p>" }],
			navPoints: [{ label: "TOC Label", href: "c1.xhtml" }],
		});
		const r = await parse(bytes);
		expect(r.content).toBe("# Real Heading\n\nBody.");
	});

	it("emits chapter markers for a nested NCX (chapters under parts)", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "p1", href: "p1.xhtml", body: "<p>Part 1.</p>" },
				{ id: "c1", href: "c1.xhtml", body: "<p>Chapter 1 body.</p>" },
				{ id: "c2", href: "c2.xhtml", body: "<p>Chapter 2 body.</p>" },
				{ id: "p2", href: "p2.xhtml", body: "<p>Part 2.</p>" },
				{ id: "c3", href: "c3.xhtml", body: "<p>Chapter 3 body.</p>" },
			],
			navPoints: [
				{
					label: "Part I",
					href: "p1.xhtml",
					children: [
						{ label: "1: Alpha", href: "c1.xhtml" },
						{ label: "2: Beta", href: "c2.xhtml" },
					],
				},
				{
					label: "Part II",
					href: "p2.xhtml",
					children: [{ label: "3: Gamma", href: "c3.xhtml" }],
				},
			],
		});
		const r = await parse(bytes);
		expect(r.chapters?.map((c) => c.title)).toEqual([
			"Part I",
			"1: Alpha",
			"2: Beta",
			"Part II",
			"3: Gamma",
		]);
		expect(r.chapters?.map((c) => c.level)).toEqual([undefined, 1, 1, undefined, 1]);
	});

	it("ignores fragment identifiers in TOC href", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "c1", href: "c1.xhtml", body: "<p>A.</p>" },
				{ id: "c2", href: "c2.xhtml", body: "<p>B.</p>" },
			],
			navPoints: [
				{ label: "Anchored", href: "c1.xhtml#top" },
				{ label: "Plain", href: "c2.xhtml" },
			],
		});
		const r = await parse(bytes);
		expect(r.chapters?.map((c) => c.title)).toEqual(["Anchored", "Plain"]);
	});

	it("computes byte offsets correctly for multi-byte UTF-8 content", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Café—€</p>" },
				{ id: "c2", href: "c2.xhtml", title: "Two", body: "<p>Tail.</p>" },
			],
		});
		const r = await parse(bytes);
		const firstBytes = utf8ByteLength("Café—€");
		expect(firstBytes).toBeGreaterThan("Café—€".length);
		// First section carries the injected "# One\n\n" heading ahead of the body.
		expect(r.chapters?.[1].startByte).toBe(utf8ByteLength("# One\n\nCafé—€") + 2);
	});

	it("skips sections with no extractable text but keeps their Contents entry, without breaking offsets", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "empty", href: "empty.xhtml", body: "<div></div>" },
				{ id: "c1", href: "c1.xhtml", title: "Real", body: "<p>Body.</p>" },
			],
			navPoints: [
				{ label: "Empty Front", href: "empty.xhtml" },
				{ label: "Real", href: "c1.xhtml" },
			],
		});
		const r = await parse(bytes);
		expect(r.chapters).toEqual([
			{ title: "Empty Front", startByte: 0 },
			{ title: "Real", startByte: 0 },
		]);
		expect(r.content).toBe("# Real\n\nBody.");
	});

	// happy-dom's CSS selector engine cannot parse epubjs's `nav[*|type="toc"]` namespace
	// selector, so EPUB3 nav docs cannot be exercised in this test env. Real browsers
	// (and the Capacitor WebView) handle it, so this path works in production.
	it.skip("supports EPUB3 nav.xhtml in place of NCX", async () => {
		const bytes = await buildEpub({
			useEpub3Nav: true,
			chapters: [
				{ id: "c1", href: "c1.xhtml", body: "<p>One.</p>" },
				{ id: "c2", href: "c2.xhtml", body: "<p>Two.</p>" },
			],
			navPoints: [
				{ label: "First", href: "c1.xhtml" },
				{ label: "Second", href: "c2.xhtml" },
			],
		});
		const r = await parse(bytes);
		expect(r.chapters?.map((c) => c.title)).toEqual(["First", "Second"]);
	});

	it("handles spine items not present in TOC (front-matter without TOC entry)", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "cover", href: "cover.xhtml", body: "<p>Cover page.</p>" },
				{ id: "c1", href: "c1.xhtml", body: "<p>Chapter body.</p>" },
			],
			navPoints: [{ label: "Chapter One", href: "c1.xhtml" }],
		});
		const r = await parse(bytes);
		expect(r.chapters).toHaveLength(1);
		expect(r.chapters?.[0].title).toBe("Chapter One");
		expect(r.chapters?.[0].startByte).toBe(utf8ByteLength("Cover page.") + 2);
	});

	it("falls back to filename when metadata title is missing", async () => {
		const bytes = await buildEpub({
			title: "",
			chapters: [{ id: "c1", href: "c1.xhtml", body: "<p>x</p>" }],
		});
		const r = await epubParser.parse({ kind: "bytes", bytes, fileName: "Some File.epub" });
		expect(r.title).toBe("Some File");
	});
});

describe("epub series", () => {
	const chapters = [{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Hi.</p>" }];
	const extraMetadata =
		'<meta name="calibre:series" content="Red Rising"/><meta name="calibre:series_index" content="3"/>';

	for (const opfDir of [undefined, "OEBPS"]) {
		it(`reads the series with the OPF ${opfDir ? `in ${opfDir}/` : "at the zip root"}`, async () => {
			const r = await parse(await buildEpub({ chapters, extraMetadata, opfDir }));
			expect(r.seriesName).toBe("Red Rising");
			expect(r.seriesIndex).toBe(3);
			expect(r.content).toContain("Hi.");
		});
	}
});

describe("epub broken files", () => {
	// Under the default test timeout, so the 15s ready timeout cannot be what ends it.
	it("rejects a truncated EPUB without waiting out the ready timeout", async () => {
		const full = await buildEpub({
			title: "Whole",
			chapters: [{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Hi.</p>" }],
		});
		await expect(
			epubParser.parse({ kind: "bytes", bytes: full.slice(0, 64), fileName: "cut.epub" }),
		).rejects.toThrow("EPUB_INVALID");
	});
});
