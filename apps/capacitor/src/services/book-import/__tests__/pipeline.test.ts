// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { importTokenizerVersion } from "@lesefluss/book-import";
import { ARTICLE_HTML } from "@lesefluss/book-import/test-fixtures/article";
import { buildEpub } from "@lesefluss/book-import/test-fixtures/build-epub";
import { describe, expect, it, vi } from "vitest";
import { importErrorMessage } from "../../../pages/library/import-errors";

vi.mock("../commit", () => ({ commitBook: vi.fn() }));
vi.mock("../image-prepare", () => ({ prepareImageOffThread: vi.fn() }));

const { assertReadable, importOptions, parse, parseAndCommit, pipelineOptions } = await import(
	"../pipeline"
);
const { commitBook } = await import("../commit");
const { setNewReaderOn, unlockLabs } = await import("../../reader-labs");

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

describe("parse", () => {
	it.each([
		["empty.txt", ""],
		["blank.md", "  \n\n "],
	])("refuses %s, which has nothing to read", async (fileName, text) => {
		await expect(parse({ kind: "bytes", bytes: bytesOf(text), fileName })).rejects.toThrow(
			"FILE_EMPTY",
		);
	});

	it("stages a file with text", async () => {
		const staged = await parse({ kind: "bytes", bytes: bytesOf("Hello."), fileName: "a.txt" });
		expect(staged.payload.content).toBe("Hello.");
	});
});

describe("assertReadable", () => {
	it("lets a book of images only through", () => {
		expect(() =>
			assertReadable({
				content: "",
				images: [{ key: "i1", dataUrl: "", mediaType: "image/png" }] as never,
			}),
		).not.toThrow();
	});

	it("lets a page book of no text through, and still refuses a file of nothing", () => {
		expect(() => assertReadable({ content: "", pageCount: 2 })).not.toThrow();
		expect(() => assertReadable({ content: " ", pageCount: 0 })).toThrow("FILE_EMPTY");
	});
});

describe("importOptions", () => {
	it("keeps the legacy EPUB importer while the labs reader is off", () => {
		expect(importOptions()).toBe(pipelineOptions);
		expect(importOptions().bookFormat).toBeUndefined();
	});

	it("opts local files into the book-format importer, styled in a frame, with the labs reader on", () => {
		unlockLabs();
		setNewReaderOn(true);
		try {
			const options = importOptions();
			expect(options.bookFormat?.createSectionHost).toBeTypeOf("function");
			expect(options.prepareImage).toBe(pipelineOptions.prepareImage);
		} finally {
			setNewReaderOn(false);
		}
	});

	it("keeps an article fetched by URL on the legacy importer while the labs reader is off", () => {
		expect(importOptions({ source: "url" })).toBe(pipelineOptions);
	});

	it("imports an article fetched by URL with the article importer, the server's, with the labs reader on", async () => {
		unlockLabs();
		setNewReaderOn(true);
		try {
			expect(importOptions({ source: "url" }).bookFormat).toEqual({ article: true });
			const staged = await parse(
				{
					kind: "bytes",
					bytes: bytesOf(ARTICLE_HTML),
					fileName: "river.html",
					mimeType: "text/html",
				},
				{ source: "url" },
			);
			const em = staged.payload.markup?.marks.find((m) => m.type === "em");
			expect(em && staged.payload.content.slice(em.start, em.end)).toBe("forty kilometres");
			expect(importTokenizerVersion(staged.payload)).toBe(2);
		} finally {
			setNewReaderOn(false);
		}
	});
});

describe("parse with the labs reader", () => {
	const fixedLayout = (body = "<p>Panel.</p>") =>
		buildEpub({
			title: "Comic",
			extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			chapters: [{ id: "c1", href: "c1.xhtml", title: "One", body }],
		});

	it("imports a fixed-layout EPUB with the legacy importer while labs is off", async () => {
		const staged = await parse({ kind: "bytes", bytes: await fixedLayout(), fileName: "c.epub" });
		expect(staged.payload.markup).toBeUndefined();
	});

	it("runs the book-format importer with labs on, which refuses a missing picture with a reason", async () => {
		unlockLabs();
		setNewReaderOn(true);
		try {
			const bytes = await fixedLayout('<img src="none.png" alt=""/>');
			const err = await parse({ kind: "bytes", bytes, fileName: "c.epub" }).catch(
				(e: unknown) => e,
			);
			expect(err).toEqual(new Error("EPUB_FIXED_LAYOUT"));
			expect(importErrorMessage(err)).toMatch(/fixed-layout EPUB has a page that can't be shown/);
		} finally {
			setNewReaderOn(false);
		}
	});

	it("stops an archive that unpacks past the limit and stores nothing", async () => {
		const bytes = new Uint8Array(
			await buildEpub({ chapters: [{ id: "c1", href: "c1.xhtml", body: "<p>Boom.</p>" }] }),
		);
		const view = new DataView(bytes.buffer);
		for (let i = bytes.length - 22; i >= 0; i--) {
			if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 0xfffffff0, true);
		}
		unlockLabs();
		setNewReaderOn(true);
		vi.mocked(commitBook).mockClear();
		try {
			const err = await parseAndCommit({
				kind: "bytes",
				bytes: bytes.buffer,
				fileName: "b.epub",
			}).catch((e: unknown) => e);
			expect(err).toEqual(new Error("IMPORT_TOO_LARGE"));
			expect(importErrorMessage(err)).toMatch(/Nothing was saved/);
			expect(commitBook).not.toHaveBeenCalled();
		} finally {
			setNewReaderOn(false);
		}
	});
});
