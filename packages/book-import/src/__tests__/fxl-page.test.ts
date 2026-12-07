// The test DOM would fetch a parsed document's frames and stylesheets, which a browser's DOMParser never does.
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true}}
import { describe, expect, it } from "vitest";
import { resolvePath } from "../comic/fxl";
import {
	FXL_FRAME_CSP,
	FXL_PAGE_RESOURCE_BYTES,
	parseViewport,
	sanitizedPageHtml,
	viewportOf,
} from "../comic/fxl-page";
import { LANDSCAPE_PNG_BASE64 } from "../test-fixtures/build-epub";
import { base64ToArrayBuffer } from "../utils/encoding";

const PNG = new Uint8Array(base64ToArrayBuffer(LANDSCAPE_PNG_BASE64));
const SIZE = { width: 600, height: 800 };

const doc = (body: string, head = "") =>
	new DOMParser().parseFromString(
		`<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head><body>${body}</body></html>`,
		"application/xhtml+xml",
	);

const sanitize = (body: string, head = "", files: Record<string, Uint8Array> = {}) =>
	sanitizedPageHtml(
		doc(body, head),
		"OEBPS/p.xhtml",
		SIZE,
		async (path) => files[path] ?? null,
		resolvePath,
	);

describe("a fixed-layout page's viewport", () => {
	it("reads width and height in either order and spacing", () => {
		expect(parseViewport("width=600, height=800")).toEqual(SIZE);
		expect(parseViewport("height=800,width=600.5")).toEqual({ width: 600.5, height: 800 });
		expect(viewportOf(doc("", '<meta name="viewport" content="width=600,height=800"/>'))).toEqual(
			SIZE,
		);
	});

	it("is null without both, or past any page's bounds", () => {
		for (const content of [
			"width=device-width",
			"width=600",
			"width=0, height=800",
			"width=600, height=99999",
		])
			expect(parseViewport(content)).toBeNull();
		expect(viewportOf(doc(""))).toBeNull();
	});
});

describe("a sanitized fixed-layout page", () => {
	it("starts with its own CSP and no referrer, before anything of the book", async () => {
		const html = await sanitize("<p>x</p>", "<style>p{color:red}</style>");
		const head = html.indexOf("<head>");
		expect(html.indexOf(`content="${FXL_FRAME_CSP}"`)).toBeGreaterThan(head);
		expect(html.indexOf(FXL_FRAME_CSP)).toBeLessThan(html.indexOf("p{color:red}"));
		expect(html).toContain('<meta name="referrer" content="no-referrer">');
		expect(html).toContain("html{width:600px;height:800px;overflow:hidden}");
	});

	it("writes no script, handler, frame, form, media, base or link hint", async () => {
		const html = await sanitize(
			'<script>alert(1)</script><div onclick="x()" onmouseover="y()">t</div>' +
				'<iframe src="https://e.invalid/f"></iframe><object data="https://e.invalid/o"></object>' +
				'<embed src="https://e.invalid/e"/><form action="https://e.invalid/f"><input name="q"/></form>' +
				'<video poster="https://e.invalid/v" src="https://e.invalid/v"></video><audio src="https://e.invalid/a"></audio>' +
				'<svg xmlns="http://www.w3.org/2000/svg"><script>1</script><use href="https://e.invalid/u#x"/><foreignObject><div>f</div></foreignObject></svg>',
			'<link rel="preconnect" href="https://e.invalid"/><link rel="dns-prefetch" href="https://e.invalid"/>' +
				'<base href="https://e.invalid/"/><meta http-equiv="refresh" content="0;url=https://e.invalid/r"/>',
		);
		expect(html).not.toMatch(
			/e\.invalid|<script|onclick|onmouseover|<iframe|<object|<embed|<form|<input|<video|<audio|<base|refresh|<use|foreignObject/i,
		);
		expect(html).toContain("<div>t</div>");
	});

	it("turns a link into plain text", async () => {
		const html = await sanitize(
			'<a href="https://e.invalid/x" ping="https://e.invalid/p" class="c">go</a>',
		);
		expect(html).toContain('<span class="c">go</span>');
		expect(html).not.toContain("e.invalid");
	});

	it("inlines the book's own picture by its bytes and drops a remote or missing one", async () => {
		const html = await sanitize(
			'<img src="images/p.png" alt="a"/><img src="https://e.invalid/i.png"/><img src="images/none.png"/><img src="text.txt"/>',
			"",
			{ "OEBPS/images/p.png": PNG, "OEBPS/text.txt": new TextEncoder().encode("hello") },
		);
		expect(html.match(/<img/g)).toHaveLength(1);
		expect(html).toContain(`src="data:image/png;base64,${LANDSCAPE_PNG_BASE64.slice(0, 20)}`);
		expect(html).not.toContain("e.invalid");
	});

	it("inlines CSS images and fonts and makes @import, remote urls and image-set inert", async () => {
		const css =
			'@import url("https://e.invalid/i.css"); @import "x.css";' +
			'@font-face{font-family:F;src:url(fonts/f.ttf)} .a{background:url("images/p.png")}' +
			'.b{background:url(https://e.invalid/b.png)} .c{background-image:image-set("https://e.invalid/s.png" 1x)}' +
			".d{filter:url(#local)}";
		const html = await sanitize(
			`<p style="background:url('images/p.png')">x</p>`,
			'<link rel="stylesheet" href="s.css"/>',
			{
				"OEBPS/s.css": new TextEncoder().encode(css),
				"OEBPS/images/p.png": PNG,
				"OEBPS/fonts/f.ttf": new Uint8Array([0, 1, 0, 0, 9, 9]),
			},
		);
		expect(html).not.toMatch(/e\.invalid|@import/);
		expect(html).toContain('url("data:font/ttf;base64,');
		expect(html.match(/url\((?:"|&quot;)data:image\/png;base64,/g)).toHaveLength(2);
		expect(html).toContain('url("data:,")');
		expect(html).toContain("background-image:none");
		expect(html).toContain('url("#local")');
	});

	it("catches an escaped or commented url() and fetches nothing through it", async () => {
		const html = await sanitize(
			"<p>x</p>",
			"<style>.a{background:u\\72l(https://e.invalid/a.png)} .b{background:url/**/(https://e.invalid/b)} " +
				".c{background:\\75 rl('https://e.invalid/c')} @\\69mport 'https://e.invalid/i.css'; .d{color:red} /* open</style>",
		);
		expect(html).not.toContain("e.invalid");
		expect(html).toContain(".d{color:red}");
	});

	it("drops an SVG attribute whose escaped value reaches outside", async () => {
		const html = await sanitize(
			'<svg><rect fill="u\\72l(https://e.invalid/f)" mask="url(#m)"/></svg>',
		);
		expect(html).not.toContain("e.invalid");
		expect(html).toContain('mask="url(#m)"');
		const imageSet = await sanitize(
			"<svg><rect mask=\"image-set('https://e.invalid/m' 1x)\"/></svg>",
		);
		expect(imageSet).not.toContain("e.invalid");
		const wideSpace = await sanitize(
			'<svg><rect mask="url( #m)" fill="url(　#f)" clip-path="url( #c )"/></svg>',
		);
		expect(wideSpace).not.toMatch(/mask=|fill=/);
		expect(wideSpace).toContain('clip-path="url( #c )"');
	});

	// Without the atomic white space in CSS_URL these took seconds to minutes and froze the reader.
	it("rewrites a long run of url( or of white space in linear time", async () => {
		const chain = await sanitize(
			"<p>x</p>",
			`<style>.a{background:${"url(".repeat(50_000)}}</style>`,
		);
		expect(chain).not.toContain("url(url(");
		const spaces = await sanitize(
			"<p>x</p>",
			`<style>.a{background:url(${" ".repeat(200_000)}x}</style>`,
		);
		expect(spaces).not.toMatch(/url\(\s+x/);
	});

	it("writes no data: URL of the book's own, even one left unterminated", async () => {
		const html = await sanitize(
			`<p style='background:url("data:image/png;base64,AAAA'>x</p>`,
			`<style>.b{background:url("data:image/png;base64,BBBB</style>`,
		);
		expect(html).not.toMatch(/url\(\s*"data:image\/png;base64,AAAA/);
		expect(html).not.toMatch(/url\(\s*"data:image\/png;base64,BBBB/);
	});

	it("drops a picture whose header names more pixels than a page may decode", async () => {
		const huge = PNG.slice();
		new DataView(huge.buffer).setUint32(16, 30_000);
		new DataView(huge.buffer).setUint32(20, 30_000);
		const html = await sanitize('<img src="h.png"/><img src="p.png"/>', "", {
			"OEBPS/h.png": huge,
			"OEBPS/p.png": PNG,
		});
		expect(html.match(/<img/g)).toHaveLength(1);
	});

	it("cannot close its style element from inside the book's CSS", async () => {
		const html = await sanitize(
			"<p>x</p>",
			"<style>p{color:red}&lt;/style&gt;&lt;script&gt;1&lt;/script&gt;</style>",
		);
		expect(html).not.toContain("<script");
		expect(html.match(/<\/style>/g)).toHaveLength(2);
	});

	it("escapes text and attributes", async () => {
		const html = await sanitize('<p title="&quot;&gt;&lt;script&gt;">&lt;b&gt;</p>');
		expect(html).toContain('<p title="&quot;&gt;&lt;script&gt;">&lt;b&gt;</p>');
	});

	it("stops a page whose resources together pass the budget", async () => {
		const big = new Uint8Array(FXL_PAGE_RESOURCE_BYTES / 2 + 1);
		big.set(PNG);
		const files = { "OEBPS/a.png": big, "OEBPS/b.png": big };
		await expect(sanitize('<img src="a.png"/><img src="b.png"/>', "", files)).rejects.toThrow(
			"IMPORT_TOO_LARGE",
		);
		await expect(sanitize('<img src="a.png"/><img src="a.png"/>', "", files)).resolves.toContain(
			"data:image/png",
		);
	});

	it("stops a page that writes one picture out again and again past the output bound", async () => {
		const picture = new Uint8Array(8 * 1024 * 1024);
		picture.set(PNG);
		const files = { "OEBPS/a.png": picture };
		await expect(sanitize('<img src="a.png"/>'.repeat(8), "", files)).rejects.toThrow(
			"IMPORT_TOO_LARGE",
		);
		await expect(
			sanitize("<p>x</p>", `<style>${"p{background:url(a.png)}".repeat(8)}</style>`, files),
		).rejects.toThrow("IMPORT_TOO_LARGE");
		await expect(sanitize('<img src="a.png"/>'.repeat(2), "", files)).resolves.toContain(
			"data:image/png",
		);
	});

	it("keeps a path that leaves the book out", async () => {
		const read: string[] = [];
		await sanitizedPageHtml(
			doc(
				'<img src="../../etc/p.png"/><img src="/abs.png"/>',
				'<link rel="stylesheet" href="../../x.css"/>',
			),
			"OEBPS/p.xhtml",
			SIZE,
			async (path) => {
				read.push(path);
				return null;
			},
			resolvePath,
		);
		expect(read).toEqual([]);
	});
});
