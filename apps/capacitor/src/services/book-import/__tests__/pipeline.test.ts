import { buildEpub } from "@lesefluss/book-import/test-fixtures/build-epub";
import { describe, expect, it, vi } from "vitest";
import { importErrorMessage } from "../../../pages/library/import-errors";

vi.mock("../commit", () => ({ commitBook: vi.fn() }));
vi.mock("../image-prepare", () => ({ prepareImageOffThread: vi.fn() }));

const { assertReadable, importOptions, parse, pipelineOptions } = await import("../pipeline");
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
});

describe("importOptions", () => {
	it("keeps the legacy EPUB importer while the labs reader is off", () => {
		expect(importOptions()).toBe(pipelineOptions);
		expect(importOptions().epubFormat).toBeUndefined();
	});

	it("opts EPUBs into the book-format importer, styled in a frame, with the labs reader on", () => {
		unlockLabs();
		setNewReaderOn(true);
		try {
			const options = importOptions();
			expect(options.epubFormat?.createSectionHost).toBeTypeOf("function");
			expect(options.prepareImage).toBe(pipelineOptions.prepareImage);
		} finally {
			setNewReaderOn(false);
		}
	});
});

describe("parse with the labs reader", () => {
	const fixedLayout = () =>
		buildEpub({
			title: "Comic",
			extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			chapters: [{ id: "c1", href: "c1.xhtml", title: "One", body: "<p>Panel.</p>" }],
		});

	it("imports a fixed-layout EPUB with the legacy importer while labs is off", async () => {
		const staged = await parse({ kind: "bytes", bytes: await fixedLayout(), fileName: "c.epub" });
		expect(staged.payload.markup).toBeUndefined();
	});

	it("runs the book-format importer with labs on, which refuses it with a reason", async () => {
		unlockLabs();
		setNewReaderOn(true);
		try {
			const bytes = await fixedLayout();
			const err = await parse({ kind: "bytes", bytes, fileName: "c.epub" }).catch(
				(e: unknown) => e,
			);
			expect(err).toEqual(new Error("EPUB_FIXED_LAYOUT"));
			expect(importErrorMessage(err)).toMatch(/Fixed-layout EPUBs/);
		} finally {
			setNewReaderOn(false);
		}
	});
});
