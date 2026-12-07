// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { checkBookMarkup } from "@lesefluss/core";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { declaredSectionHost, type SectionHost } from "../convert/section-host";
import {
	emptyImportReport,
	importReportCounts,
	parseImportReport,
	serializeImportReport,
} from "../import-report";
import { zipEntryUncompressedSize } from "../parsers/epub";
import { epubFormatParser } from "../parsers/epub-format";
import { buildEpub, type EpubFixture, LANDSCAPE_PNG_BASE64 } from "../test-fixtures/build-epub";
import type { BookPayload } from "../types";
import {
	assertArchiveWithinLimit,
	ImportDeadline,
	MAX_IMPORT_MS,
	MAX_TEXT_ENTRY_BYTES,
} from "../utils/import-limits";

async function parse(fixture: EpubFixture, now?: () => number): Promise<BookPayload> {
	const bytes = await buildEpub(fixture);
	return parseBytes(bytes, now);
}

function parseBytes(bytes: ArrayBuffer, now?: () => number): Promise<BookPayload> {
	return epubFormatParser.parse({ kind: "bytes", bytes, fileName: "test.epub" }, undefined, {
		bookFormat: { now },
	});
}

const chapter = (body: string): EpubFixture["chapters"][number] => ({
	id: "c1",
	href: "c1.xhtml",
	title: "One",
	body,
});

function base64(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

function fromBase64(text: string): Uint8Array {
	return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** The landscape fixture with its IHDR claiming a bitmap far past the decode cap. */
function hugePng(): string {
	const bytes = fromBase64(LANDSCAPE_PNG_BASE64);
	const view = new DataView(bytes.buffer);
	view.setUint32(16, 20_000);
	view.setUint32(20, 20_000);
	return base64(bytes);
}

describe("book-format import report", () => {
	it("keeps an unknown element's text as a generic block and lists it", async () => {
		const r = await parse({
			chapters: [
				chapter(
					'<p>Before.</p><svg-caption style="display:block">A caption.</svg-caption><x-note>Inline note.</x-note><p>After.</p>',
				),
			],
		});
		if (!r.markup) throw new Error("no markup");
		expect(r.content).toContain("A caption.");
		expect(r.content).toContain("Inline note.");
		expect(checkBookMarkup(r.markup, r.content).ok).toBe(true);
		expect(r.importReport?.unknownElements).toEqual({ "svg-caption": 1, "x-note": 1 });
		expect(r.markup.blocks).toContainEqual(
			expect.objectContaining({ kind: "generic", tag: "svg-caption" }),
		);
	});

	it("keeps a javascript: link's text, drops the link and counts it", async () => {
		const r = await parse({
			chapters: [
				chapter(
					'<p>Click <a href="javascript:alert(1)">here now</a> or <a href="https://example.com/">the site</a>.</p>',
				),
			],
		});
		expect(r.content).toContain("Click here now or the site.");
		expect(r.markup?.marks.filter((m) => m.type === "link")).toHaveLength(1);
		expect(JSON.stringify(r.markup)).not.toContain("javascript");
		expect(r.importReport?.linksDropped).toBe(1);
	});

	it("counts only the links it dropped, whatever the file marks itself", async () => {
		const r = await parse({
			chapters: [
				chapter('<p><a href="https://example.com/" data-lf-link-dropped="">Kept</a> link.</p>'),
			],
		});
		expect(r.markup?.marks.filter((m) => m.type === "link")).toHaveLength(1);
		expect(r.importReport?.linksDropped).toBe(0);
	});

	it("leaves out an image past the decode cap and bytes that are no image, keeping the text", async () => {
		const r = await parse({
			images: [
				{ href: "huge.png", base64: hugePng(), mediaType: "image/png" },
				{ href: "fake.png", base64: btoa("<html>not an image</html>"), mediaType: "image/png" },
				{ href: "ok.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" },
			],
			chapters: [
				chapter(
					'<p>One.</p><img src="huge.png" alt="Huge"/><p>Two.</p><img src="fake.png" alt="Fake"/><img src="ok.png" alt="Fine"/><p>Three.</p>',
				),
			],
		});
		for (const s of ["One.", "Two.", "Three."]) expect(r.content).toContain(s);
		expect(r.images?.map((img) => img.key)).toEqual(["/ok.png"]);
		expect(r.images?.[0]?.mime).toBe("image/png");
		expect(r.importReport?.imagesDropped).toBe(2);
	});

	it("counts a spine entry missing from the archive and keeps the other chapters", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "c1", href: "c1.xhtml", body: "<p>First chapter.</p>" },
				{ id: "c2", href: "c2.xhtml", body: "<p>Gone chapter.</p>" },
				{ id: "c3", href: "c3.xhtml", body: "<p>Third chapter.</p>" },
			],
		});
		const zip = await JSZip.loadAsync(bytes);
		const gone = Object.keys(zip.files).find((name) => name.endsWith("c2.xhtml"));
		if (!gone) throw new Error("fixture has no c2");
		zip.remove(gone);
		const r = await parseBytes(await zip.generateAsync({ type: "arraybuffer" }));
		expect(r.content).toContain("First chapter.");
		expect(r.content).toContain("Third chapter.");
		expect(r.importReport?.sectionsSkipped).toBe(1);
	});

	it("keeps the text of a section the styled pass fails on, as plain paragraphs", async () => {
		const bytes = await buildEpub({
			chapters: [
				{ id: "c1", href: "c1.xhtml", body: "<p>First chapter.</p>" },
				{
					id: "c2",
					href: "c2.xhtml",
					body: "<p>Broken <em>styled</em> part.</p><p>Its second line.</p>",
				},
				{ id: "c3", href: "c3.xhtml", body: "<p>Third chapter.</p>" },
			],
		});
		const createSectionHost = (): SectionHost => ({
			async load(parsed) {
				const loaded = await declaredSectionHost.load(parsed);
				if (!loaded.body.textContent?.includes("Broken")) return loaded;
				return {
					...loaded,
					styleOf: () => {
						throw new Error("style engine crashed");
					},
				};
			},
		});
		const r = await epubFormatParser.parse(
			{ kind: "bytes", bytes, fileName: "test.epub" },
			undefined,
			{
				bookFormat: { createSectionHost },
			},
		);
		expect(r.content).toContain(
			"First chapter.\n\nBroken styled part.\n\nIts second line.\n\nThird chapter.",
		);
		expect(r.importReport?.sectionsSkipped).toBe(0);
		expect(r.importReport?.structuresDropped).toBe(1);
		expect(r.markup && checkBookMarkup(r.markup, r.content).ok).toBe(true);
	});

	it("reports nothing for a clean book", async () => {
		const r = await parse({ chapters: [chapter("<p>Plain.</p>")] });
		expect(Object.values(importReportCounts(r.importReport ?? emptyImportReport()))).toEqual(
			Object.values(importReportCounts(emptyImportReport())),
		);
	});
});

describe("import limits", () => {
	/** A real archive whose central directory claims one entry inflates to ~4 GiB. */
	async function zipBomb(): Promise<ArrayBuffer> {
		const bytes = new Uint8Array(await buildEpub({ chapters: [chapter("<p>Boom.</p>")] }));
		const view = new DataView(bytes.buffer);
		for (let i = bytes.length - 22; i >= 0; i--) {
			if (view.getUint32(i, true) === 0x02014b50) {
				view.setUint32(i + 24, 0xfffffff0, true);
				break;
			}
		}
		return bytes.buffer;
	}

	/** Sets the inflated size the central directory declares for `name`. */
	function declare(bytes: Uint8Array, name: string, size: number): void {
		const view = new DataView(bytes.buffer);
		const decoder = new TextDecoder();
		for (let i = bytes.length - 22; i >= 0; i--) {
			if (view.getUint32(i, true) !== 0x02014b50) continue;
			const nameLength = view.getUint16(i + 28, true);
			if (decoder.decode(bytes.subarray(i + 46, i + 46 + nameLength)) === name) {
				view.setUint32(i + 24, size, true);
				return;
			}
		}
		throw new Error(`no entry ${name}`);
	}

	it("refuses an archive that declares more than the limit, before reading it", async () => {
		await expect(parseBytes(await zipBomb())).rejects.toThrow("IMPORT_TOO_LARGE");
	});

	it("refuses an entry that inflates past the size it declares, without inflating it all", async () => {
		const zip = await JSZip.loadAsync(await buildEpub({ chapters: [chapter("<p>Fine.</p>")] }));
		zip.file("OEBPS/filler.bin", new Uint8Array(16 * 1024 * 1024));
		const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
		declare(bytes, "OEBPS/filler.bin", 10);
		await expect(parseBytes(bytes.slice().buffer)).rejects.toThrow("IMPORT_TOO_LARGE");
	});

	it("passes an ordinary archive and refuses it under a smaller limit", async () => {
		const bytes = await buildEpub({ chapters: [chapter("<p>Fine.</p>")] });
		await expect(assertArchiveWithinLimit(bytes, new ImportDeadline())).resolves.toBeUndefined();
		await expect(assertArchiveWithinLimit(bytes, new ImportDeadline(), 10)).rejects.toThrow(
			"IMPORT_TOO_LARGE",
		);
	});

	it("reads the sizes of an archive with bytes before it as the reader does", async () => {
		const archive = new Uint8Array(await buildEpub({ chapters: [chapter("<p>Fine.</p>")] }));
		const shifted = new Uint8Array(archive.length + 1024);
		shifted.set(archive, 1024);
		await expect(
			assertArchiveWithinLimit(shifted.buffer, new ImportDeadline(), 10),
		).rejects.toThrow("IMPORT_TOO_LARGE");
	});

	it("passes an archive with an empty file in it", async () => {
		const zip = await JSZip.loadAsync(await buildEpub({ chapters: [chapter("<p>Fine.</p>")] }));
		zip.file("OEBPS/empty.css", "");
		const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
		await expect(assertArchiveWithinLimit(bytes, new ImportDeadline())).resolves.toBeUndefined();
		await expect(parseBytes(bytes)).resolves.toMatchObject({
			content: expect.stringContaining("Fine."),
		});
	});

	it("refuses a text entry past the section limit before the reader opens it", async () => {
		const zip = await JSZip.loadAsync(await buildEpub({ chapters: [chapter("<p>Fine.</p>")] }));
		zip.file("OEBPS/content.opf.bak.opf", "x");
		const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
		declare(bytes, "OEBPS/content.opf.bak.opf", MAX_TEXT_ENTRY_BYTES + 1);
		await expect(
			assertArchiveWithinLimit(bytes.slice().buffer, new ImportDeadline()),
		).rejects.toThrow("IMPORT_TOO_LARGE");
	});

	it("leaves bytes that are no archive to the reader", async () => {
		const text = new TextEncoder().encode("plain text").buffer as ArrayBuffer;
		await expect(assertArchiveWithinLimit(text, new ImportDeadline(), 10)).resolves.toBeUndefined();
	});

	it("looks an entry's size up by the decoded path the reader opens", () => {
		const book = {
			archive: {
				zip: {
					file: (name: string) =>
						name === "c 1.xhtml" ? { _data: { uncompressedSize: 5 } } : null,
				},
			},
		} as unknown as Parameters<typeof zipEntryUncompressedSize>[0];
		expect(zipEntryUncompressedSize(book, "/c%201.xhtml")).toBe(5);
	});

	it("stops an import that runs past the time limit and returns nothing", async () => {
		let t = 0;
		const clock = () => {
			t += MAX_IMPORT_MS / 3;
			return t;
		};
		const fixture: EpubFixture = {
			chapters: Array.from({ length: 6 }, (_, i) => ({
				id: `c${i}`,
				href: `c${i}.xhtml`,
				body: `<p>Chapter ${i}.</p>`,
			})),
		};
		await expect(parse(fixture, clock)).rejects.toThrow("IMPORT_TIMEOUT");
	});

	it("lets a deadline pass while the clock stays inside the limit", () => {
		let t = 0;
		const deadline = new ImportDeadline(() => t, 100);
		t = 99;
		expect(() => deadline.check()).not.toThrow();
		t = 101;
		expect(() => deadline.check()).toThrow("IMPORT_TIMEOUT");
	});
});

describe("import report codec", () => {
	it("round-trips a report", () => {
		const report = {
			...emptyImportReport(),
			unknownElements: { "svg-caption": 2 },
			linksDropped: 1,
			imagesScaled: 3,
		};
		expect(parseImportReport(serializeImportReport(report))).toEqual(report);
	});

	it("is null for a stored value that is no report", () => {
		expect(parseImportReport("{")).toBeNull();
		expect(parseImportReport("[1]")).toBeNull();
	});

	it("reads a tampered report as counts and tag names only", () => {
		const json = JSON.stringify({
			linksDropped: -1,
			imagesDropped: 1.5,
			imagesScaled: "3",
			sectionsSkipped: 2,
			unknownElements: { "<b>": 1, ok: 2, x: 0 },
		});
		expect(parseImportReport(json)).toEqual({
			...emptyImportReport(),
			sectionsSkipped: 2,
			unknownElements: { ok: 2 },
		});
	});

	it("is null for a book without a report", () => {
		expect(parseImportReport(null)).toBeNull();
	});
});
