// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { type BookMarkup, checkBookMarkup, WordIndex } from "@lesefluss/core";
import { Readability } from "@mozilla/readability";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { importTokenizerVersion, runImportPipeline } from "../pipeline";
import { ARTICLE_HTML, ARTICLE_WORDS } from "../test-fixtures/article";
import type { BookPayload, DomParserLike, ImportPipelineOptions } from "../types";

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const linkedom = () => new LinkedomDOMParser() as unknown as DomParserLike;

function importArticle(html: string, options: ImportPipelineOptions = {}): Promise<BookPayload> {
	return runImportPipeline(
		{ kind: "bytes", bytes: bytesOf(html), fileName: "example.html", mimeType: "text/html" },
		{ ...options, bookFormat: { article: true, ...options.bookFormat } },
	);
}

function styled(markup: BookMarkup | undefined | null, text: string) {
	if (!markup) throw new Error("no markup");
	const slice = (r: { start: number; end: number }) => text.slice(r.start, r.end);
	return {
		marks: (type: string) => markup.marks.filter((m) => m.type === type).map(slice),
		blocks: (kind: string) => {
			const out: string[] = [];
			const walk = (blocks: BookMarkup["blocks"]) => {
				for (const b of blocks) {
					if (b.kind === kind) out.push(slice(b));
					if ("children" in b && b.children) walk(b.children);
				}
			};
			walk(markup.blocks);
			return out;
		},
		headings: () => markup.headings.map(slice),
	};
}

afterEach(() => vi.restoreAllMocks());

describe("the article importer", () => {
	it("styles headings, emphasis, lists, quotes and code, keeping every word", async () => {
		const r = await importArticle(ARTICLE_HTML);
		expect(checkBookMarkup(r.markup, r.content).ok).toBe(true);
		const s = styled(r.markup, r.content);
		expect(s.headings()).toContain("What the ferryman said");
		expect(s.marks("em")).toContain("forty kilometres");
		expect(s.marks("strong")).toContain("never safe after dark");
		expect(s.marks("code").join(" ")).toContain("level = stone - mark");
		expect(s.blocks("quote").join(" ")).toContain("Keep to the left of the pillars");
		expect(s.blocks("listItem")).toEqual(
			expect.arrayContaining(["Bring a rope that is long enough.", "Leave before noon."]),
		);
		expect(s.blocks("preformatted").join(" ")).toContain("stone 4.2");
		for (const word of ARTICLE_WORDS) expect(r.content).toContain(word);
		expect(r.content).not.toMatch(/^#/m);
	});

	it("keeps only what Readability finds: no navigation, footer or script text", async () => {
		const r = await importArticle(ARTICLE_HTML);
		expect(r.content).not.toContain("Copyright Example Site");
		expect(r.content).not.toContain("postMessage");
		expect(r.content).not.toMatch(/\bAbout\b/);
		expect(r.title).toMatch(/^The River Notes/);
		expect(r.fileFormat).toBe("html");
		expect(r.language).toBe("en");
	});

	it("links only http(s) targets and drops every image", async () => {
		const r = await importArticle(ARTICLE_HTML);
		const links = (r.markup?.marks ?? []).filter((m) => m.type === "link");
		expect(links.map((l) => ("href" in l ? l.href : null))).toEqual(["https://example.org/gauges"]);
		expect(r.content).toContain("script link");
		expect(r.markup?.imageAnchors).toEqual([]);
		expect(r.images ?? []).toEqual([]);
	});

	it("never turns a relative link into one to the importing app's own origin", async () => {
		const html =
			'<html><body><article><p>See <a href="/about">the about page</a> and <a href="#n1">note one</a> for more.</p></article></body></html>';
		for (const domParser of [undefined, linkedom]) {
			const r = await importArticle(html, { domParser });
			expect(r.content).toBe("See the about page and note one for more.");
			expect((r.markup?.marks ?? []).filter((m) => m.type === "link")).toEqual([]);
		}
	});

	it("fetches nothing the page names while it parses", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		await importArticle(ARTICLE_HTML, { domParser: linkedom });
		await importArticle(ARTICLE_HTML);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("makes the same book under linkedom, the server's DOM, as in the app's", async () => {
		const app = await importArticle(ARTICLE_HTML);
		const server = await importArticle(ARTICLE_HTML, { domParser: linkedom });
		expect(server.content).toBe(app.content);
		expect(server.markup).toEqual(app.markup);
		expect(WordIndex.build(server.content, 2).wordCount).toBe(
			WordIndex.build(app.content, 2).wordCount,
		);
	});

	it("is a tokenizer v2 book, unlike the legacy article import", async () => {
		const legacy = await runImportPipeline({
			kind: "bytes",
			bytes: bytesOf(ARTICLE_HTML),
			fileName: "example.html",
			mimeType: "text/html",
		});
		expect(legacy.markup).toBeFalsy();
		expect(importTokenizerVersion(legacy)).toBe(1);
		expect(importTokenizerVersion(await importArticle(ARTICLE_HTML))).toBe(2);
	});

	it("converts the whole body when Readability finds no article", async () => {
		const r = await importArticle("<html><body><p>Only <em>one</em> line.</p></body></html>");
		expect(r.content).toBe("Only one line.");
		expect(styled(r.markup, r.content).marks("em")).toEqual(["one"]);
	});

	it("ignores the page's style sheets when it converts the whole body", async () => {
		vi.spyOn(Readability.prototype, "parse").mockReturnValue(null);
		const html =
			"<html><head><style>p { font-style: italic }</style></head><body><p>Only one line.</p></body></html>";
		for (const domParser of [undefined, linkedom]) {
			const r = await importArticle(html, { domParser });
			expect(r.content).toBe("Only one line.");
			expect(styled(r.markup, r.content).marks("em")).toEqual([]);
		}
	});

	it("ignores a style sheet that comes back when linkedom re-parses the article", async () => {
		const smuggled = ARTICLE_HTML.replace(
			"<p>The river starts",
			"<p><![CDATA[ --><style>p { font-style: italic }</style> ]]>The river starts",
		);
		const r = await importArticle(smuggled, { domParser: linkedom });
		expect(styled(r.markup, r.content).marks("em")).toEqual(["forty kilometres"]);
	});

	it("stops a parse that runs past its time limit", async () => {
		let t = 0;
		await expect(
			importArticle(ARTICLE_HTML, { bookFormat: { now: () => (t += 1000), limitMs: 1500 } }),
		).rejects.toThrow("IMPORT_TIMEOUT");
	});
});
