import type { EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";

/**
 * The book-format EPUB importer in a real browser (LESE-85.2): the computed
 * cascade in its sandboxed frame, and the proof that a book's scripts and
 * remote references do nothing. happy-dom answers neither.
 */
const HARNESS = "/services/book-import/__harness__/index.html";

type Markup = {
	blocks: { kind: string; children?: { kind: string; indent?: number }[] }[];
	marks: { type: string; start: number; end: number }[];
	headings: { level: number; start: number; end: number }[];
};
type Result =
	| {
			ok: true;
			content: string;
			markup: Markup | null;
			pageCount: number | null;
			ms: number;
			sections: number;
	  }
	| { ok: false; error: string; ms: number };

async function openHarness(page: Page) {
	await page.goto(HARNESS);
	await page.waitForSelector("body[data-ready='1']", { state: "attached" });
}

type HarnessWindow = Window & {
	importFixture(fixture: EpubFixture): Promise<Result>;
	loadRawSection(source: string, withCsp: boolean): Promise<string>;
	loadSanitizedWithLeak(source: string, leakUrl: string): Promise<string>;
};

/**
 * A script in the frame reports by postMessage, which works from any origin,
 * so a canary stays loud even if the frame ever lost `allow-same-origin`.
 */
const RAN = 'parent.postMessage("lf-ran", "*")';

async function countRuns(page: Page) {
	await page.evaluate(() => {
		const w = window as unknown as { __runs: number };
		w.__runs = 0;
		window.addEventListener("message", (e) => {
			if (e.data === "lf-ran") w.__runs++;
		});
	});
	return () => page.evaluate(() => (window as unknown as { __runs: number }).__runs);
}

function xhtml(head: string, body: string) {
	return `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>${head}</head><body>${body}</body></html>`;
}

function runImport(page: Page, fixture: EpubFixture): Promise<Result> {
	return page.evaluate((f) => (window as unknown as HarnessWindow).importFixture(f), fixture);
}

function marked(result: Result, type: string): string[] {
	if (!result.ok || !result.markup) return [];
	return result.markup.marks
		.filter((m) => m.type === type)
		.map((m) => result.content.slice(m.start, m.end));
}

const CSS = [
	".it { font-style: italic }",
	".sc { font-variant: small-caps }",
	".poem .i1 { margin-left: 1em } .poem .i2 { margin-left: 2em } .poem .i3 { margin-left: 3em }",
	"@media (min-width: 1px) { .wide { font-style: italic } }",
].join("\n");

test("class-only italics, small caps and verse indents come through the computed cascade", async ({
	page,
}) => {
	await openHarness(page);
	const result = await runImport(page, {
		title: "Styled",
		files: [{ href: "book.css", mediaType: "text/css", text: CSS }],
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				head: '<link rel="stylesheet" href="book.css"/>',
				body:
					'<h1>Chapter One</h1><p>A <span class="it">quiet</span> word from <span class="sc">Rome</span>, <span class="wide">wide</span>.</p>' +
					'<div class="poem"><p>Line one,</p><p class="i1">two,</p><p class="i2">three,</p><p class="i3">four.</p></div>',
			},
		],
	});
	if (!result.ok) throw new Error(result.error);
	expect(result.content).not.toContain("#");
	expect(result.markup?.headings).toEqual([expect.objectContaining({ level: 1, start: 0 })]);
	expect(marked(result, "em")).toEqual(["quiet", "wide"]);
	expect(marked(result, "smallCaps")).toEqual(["Rome"]);
	const verse = result.markup?.blocks.find((b) => b.kind === "verseGroup");
	expect((verse?.children ?? []).map((c) => c.indent ?? 0)).toEqual([0, 1, 2, 3]);
});

test("no script in the book runs and no remote style, font or image is requested", async ({
	page,
}) => {
	const remote: string[] = [];
	page.on("request", (req) => {
		if (req.url().includes("canary.invalid")) remote.push(req.url());
	});
	await page.route("**/*canary.invalid*/**", (route) => route.fulfill({ status: 200, body: "" }));
	await openHarness(page);
	const runs = await countRuns(page);
	await page.evaluate(async () => {
		// The log's control: a request the page itself makes must show up in it.
		await fetch("https://canary.invalid/control").catch(() => {});
	});
	const result = await runImport(page, {
		title: "Hostile",
		files: [
			{
				href: "remote.css",
				mediaType: "text/css",
				text:
					"@import url(https://canary.invalid/import.css);\n" +
					"@font-face { font-family: F; src: url(https://canary.invalid/font.woff2) }\n" +
					"p { font-family: F; background: url(https://canary.invalid/bg.png) }\n" +
					"h1 { background-image: image-set('https://canary.invalid/set.png' 1x) }\n" +
					"em { background: u\\72l(https://canary.invalid/escaped.png) }\n" +
					// Only the frame's cascade applies @media: proof the frame, not the declared fallback, ran.
					"@media (min-width: 1px) { .wide { font-style: italic } }",
			},
		],
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				head:
					`<script>${RAN}</script>` +
					'<link rel="stylesheet" href="remote.css"/><link rel="stylesheet" href="https://canary.invalid/link.css"/>' +
					'<base href="https://canary.invalid/"/><meta http-equiv="refresh" content="0;url=https://canary.invalid/refresh"/>' +
					"<style>@import 'https://canary.invalid/style-import.css'; div { background: url('https://canary.invalid/div.png') }</style>",
				body:
					`<h1 onclick='${RAN}'>Hostile</h1><p class="wide">Wide.</p><p>Kept <em>text</em> <img src="https://canary.invalid/img.png" onerror='${RAN}' alt="pic"/>` +
					'<img src="local.png" srcset="https://canary.invalid/srcset.png 2x" onerror=\'' +
					RAN +
					'\' alt=""/></p>' +
					`<svg xmlns="http://www.w3.org/2000/svg" onload='${RAN}'><image href="https://canary.invalid/svg.png"/>` +
					'<rect width="5" height="5" fill="url(https://canary.invalid/fill)"/></svg>' +
					'<video poster="https://canary.invalid/poster.png"><source src="https://canary.invalid/v.mp4"/>video fallback</video>' +
					'<iframe src="https://canary.invalid/frame.html"><p>frame fallback</p></iframe>' +
					`<object data="https://canary.invalid/object">object fallback</object><p style="background: url(https://canary.invalid/inline.png)">End.</p>` +
					`<script>${RAN}</script>`,
			},
			{
				id: "c2",
				href: "c2.xhtml",
				title: "Two",
				body: "",
				// No XHTML root: a meta CSP outside a real HTML head would not apply.
				raw:
					'<?xml version="1.0" encoding="utf-8"?><html><head><title>Two</title></head>' +
					'<body xmlns:h="http://www.w3.org/1999/xhtml"><h:div style="background-image: image-set(\'https://canary.invalid/nested-set.png\' 1x, linear-gradient(rgb(0,0,0),red) 2x)">Foreign root.</h:div>' +
					'<h:div><h:template shadowrootmode="open"><h:img src="https://canary.invalid/template.png"/></h:template>After template.</h:div></body></html>',
			},
			{
				id: "c3",
				href: "c3.xhtml",
				title: "Three",
				body: "",
				// Head after body, and an @namespace string a newline ends: the browser applies the @import.
				raw:
					'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body>' +
					"<style>@namespace 'a\n;@import\"https://canary.invalid/hab.css\";\n';</style><p>Late head.</p></body><head><title>Three</title></head></html>",
			},
			{
				id: "c4",
				href: "c4.xhtml",
				title: "Four",
				body: "",
				// Not well-formed, so parsed as HTML: an mXSS tree, @namespace inside strings, an escaped SVG url().
				raw:
					"<html><head><title>Four</title><style>" +
					'p{font-family:"@namespace "; background-image:url(https://canary.invalid/ns-string.png); quotes:"x"}' +
					' @x "@namespace "; @\\69mport url(https://canary.invalid/esc-import.css); @y "";</style></head>' +
					"<body><p>Tag soup.<br></p>" +
					`<math><mtext><table><mglyph><style><img src="https://canary.invalid/mxss.png" onerror='${RAN}'></style></mglyph></table></mtext></math>` +
					'<svg><rect width="5" height="5" mask="u\\72l(https://canary.invalid/mask.svg#m)" filter="\\75&#13;&#10;rl(https://canary.invalid/crlf.svg#f)"/></svg></body></html>',
			},
		],
	});
	if (!result.ok) throw new Error(result.error);
	expect(result.content).toContain("Late head.");
	expect(result.content).toContain("Tag soup.");
	expect(result.content).toContain("Foreign root.");
	expect(result.content).toContain("After template.");
	expect(result.content).toContain("Kept text");
	expect(result.content).toContain("End.");
	expect(result.content).toContain("video fallback");
	expect(marked(result, "em")).toContain("Wide.");
	expect(await runs()).toBe(0);
	expect(remote).toEqual(["https://canary.invalid/control"]);
});

test("the frame alone runs no script, even in a section nothing scrubbed", async ({ page }) => {
	await openHarness(page);
	const runs = await countRuns(page);
	const text = await page.evaluate(
		(src) => (window as unknown as HarnessWindow).loadRawSection(src, false),
		xhtml(
			`<script>${RAN}</script>`,
			`<p>Raw <img src="data:," onerror='${RAN}'/>section.</p><script>${RAN}</script>`,
		),
	);
	expect(text).toContain("Raw");
	expect(await runs()).toBe(0);
});

test("the section CSP alone blocks remote styles, fonts and images", async ({ page }) => {
	// Chromium reports a request the CSP blocked as a failed request, so count only the ones that reached the network.
	const remote: string[] = [];
	await page.route("**/*canary.invalid*/**", (route) => {
		remote.push(route.request().url());
		return route.fulfill({ status: 200, body: "" });
	});
	await openHarness(page);
	const source = xhtml(
		'<link rel="stylesheet" href="https://canary.invalid/link.css"/>' +
			"<style>@font-face { font-family: F; src: url(https://canary.invalid/font.woff2) } p { font-family: F; background: url(https://canary.invalid/bg.png) }</style>",
		'<p>Text <img src="https://canary.invalid/img.png" alt=""/></p>',
	);
	await page.evaluate(
		(src) => (window as unknown as HarnessWindow).loadRawSection(src, true),
		source,
	);
	expect(remote).toEqual([]);
	// The control: the same section without the CSP does reach the network.
	await page.evaluate(
		(src) => (window as unknown as HarnessWindow).loadRawSection(src, false),
		source,
	);
	expect(remote.length).toBeGreaterThan(0);
});

test("the sanitizer's CSP applies even when the section root is not XHTML", async ({ page }) => {
	const remote: string[] = [];
	await page.route("**/*canary.invalid*/**", (route) => {
		remote.push(route.request().url());
		return route.fulfill({ status: 200, body: "" });
	});
	await openHarness(page);
	const load = (src: string) =>
		page.evaluate(
			(s) =>
				(window as unknown as HarnessWindow).loadSanitizedWithLeak(
					s,
					"https://canary.invalid/leak.png",
				),
			src,
		);
	const foreign =
		'<html><head><title>t</title></head><body xmlns:h="http://www.w3.org/1999/xhtml"><h:p>Foreign.</h:p></body></html>';
	expect(await load(foreign)).toContain("Foreign.");
	expect(await load(xhtml("", "<p>Normal.</p>"))).toContain("Normal.");
	expect(remote).toEqual([]);
	// The control: an image with no CSP over it does reach the route.
	await page.evaluate(
		(src) => (window as unknown as HarnessWindow).loadRawSection(src, false),
		xhtml("", '<p><img src="https://canary.invalid/control.png" alt=""/></p>'),
	);
	expect(remote).toEqual(["https://canary.invalid/control.png"]);
});

test("a fixed-layout EPUB of text imports as a page book", async ({ page }) => {
	await openHarness(page);
	const result = await runImport(page, {
		title: "Comic",
		extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
		chapters: [{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Panel.</p>" }],
	});
	expect(result).toMatchObject({ ok: true, content: "", markup: null, pageCount: 1 });
});

test("a 60-section, 180,000-word book imports and reports its time", async ({ page }, testInfo) => {
	test.setTimeout(240_000);
	await openHarness(page);
	const paragraph = Array.from({ length: 100 }, (_, i) => `word${i}`).join(" ");
	const body = Array.from(
		{ length: 30 },
		(_, i) => `<p class="${i % 3 === 0 ? "it" : ""}">${paragraph}</p>`,
	).join("");
	const result = await runImport(page, {
		title: "Long",
		files: [{ href: "book.css", mediaType: "text/css", text: ".it { font-style: italic }" }],
		chapters: Array.from({ length: 60 }, (_, i) => ({
			id: `c${i}`,
			href: `c${i}.xhtml`,
			title: `Chapter ${i + 1}`,
			head: '<link rel="stylesheet" href="book.css"/>',
			body: `<h2>Chapter ${i + 1}</h2>${body}`,
		})),
	});
	if (!result.ok) throw new Error(result.error);
	expect(result.markup?.headings).toHaveLength(60);
	testInfo.annotations.push({ type: "import-ms", description: String(Math.round(result.ms)) });
	console.log(`book-format import, 60 sections / 180k words: ${Math.round(result.ms)} ms`);
});
