// @vitest-environment node
import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { pdfParser } from "../parsers/pdf";
import { pdfFormatParser } from "../parsers/pdf-format";
import { openPdf } from "../pdf/open";
import type { PdfByteSource } from "../pdf/range";
import { openPdfSession } from "../pdf/session";
import { buildPdf } from "../test-fixtures/build-pdf";
import type { PdfAssets, PdfjsModuleLike } from "../types";

/** Runs the real pdf.js 6 in Node, with its data files read from disk: no network. */
const pdfjsDir = fileURLToPath(new URL("../../node_modules/pdfjs-dist/", import.meta.url));
const offlineAssets: PdfAssets = {
	cMapUrl: `${pdfjsDir}cmaps/`,
	standardFontDataUrl: `${pdfjsDir}standard_fonts/`,
	wasmUrl: `${pdfjsDir}wasm/`,
	iccUrl: `${pdfjsDir}iccs/`,
};

const latin = buildPdf({
	title: "Gen",
	pages: [
		[
			["The quick brown fox jum-", "ped over the lazy dog."],
			["Second paragraph, café naïve (paren)."],
		],
		[["Page two words here."]],
	],
});
const cjk = buildPdf({ font: "cjk", pages: [[["吾輩は猫である。", "名前はまだ無い。"]]] });

const parse = (bytes: ArrayBuffer, pdfAssets?: PdfAssets) =>
	pdfParser.parse({ kind: "bytes", bytes, fileName: "a.pdf" }, undefined, { pdfAssets });

/** The pdf.js 5.6 baseline: word count and hash of the first 20 pages, as LESE-262.23 recorded them. */
function wordPrint(text: string) {
	const words = text.split(/\s+/).filter(Boolean);
	return {
		words: words.length,
		sha: createHash("sha256").update(words.join(" ")).digest("hex").slice(0, 16),
	};
}

function memorySource(data: ArrayBuffer): PdfByteSource & { reads: number[] } {
	const reads: number[] = [];
	return {
		size: data.byteLength,
		reads,
		read: async (offset, length) => {
			reads.push(length);
			return new Uint8Array(data.slice(offset, offset + length));
		},
	};
}

describe("pdf.js 6 under the untrusted settings", () => {
	it("ships no eval or new Function in its main or worker build", () => {
		for (const file of ["legacy/build/pdf.mjs", "legacy/build/pdf.worker.mjs"]) {
			const source = fs.readFileSync(`${pdfjsDir}${file}`, "utf8");
			expect(source, file).not.toMatch(/\beval\s*\(|new\s+Function\s*\(/);
		}
	});

	it("imports the generated Latin fixture word for word as on pdf.js 5.6", async () => {
		const payload = await parse(latin);
		expect(payload.title).toBe("Gen");
		expect(payload.content).toBe(
			"The quick brown fox jumped over the lazy dog.\n\nSecond paragraph, café naïve (paren).\n\nPage two words here.",
		);
		expect(wordPrint(payload.content)).toEqual({ words: 18, sha: "f1ba4ee2dd5fa882" });
		expect(payload.pageLeads).toEqual([
			"The quick brown fox jumped over the lazy dog.\n\nSecond paragraph, café naïve (paren).",
			"Page two words here.",
		]);
	});

	it("parts words of runs a gap parts, and joins a word split into two runs (LESE-414.2)", async () => {
		const columns = buildPdf({
			pages: [
				[
					[
						[
							{ x: 72, text: "Elbphilharmonie Hamburg" },
							{ x: 320, text: "Der auf diesem" },
						],
						[
							{ x: 72, text: "Reihe" },
							{ x: 160, text: "Platz" },
							{ x: 320, text: "Tick" },
							// Helvetica "Tick" is 21.996 pt wide at 12 pt: "et" starts where it ends.
							{ x: 341.996, text: "et" },
						],
					],
				],
			],
		});
		const payload = await parse(columns);
		expect(payload.content).toBe("Elbphilharmonie Hamburg Der auf diesem Reihe Platz Ticket");
	});

	it("keeps only the opening of a long page as its lead", async () => {
		const line = "Word ".repeat(40).trim();
		const payload = await parse(buildPdf({ pages: [[Array.from({ length: 20 }, () => line)]] }));
		expect(payload.pageLeads?.[0]).toBe(payload.content.slice(0, 600));
	});

	describe("1.5 and double line spacing (LESE-432.10)", () => {
		const at = (lines: [x: number, y: number, text: string][]) => ({
			getTextContent: async () => ({
				items: lines.map(([x, y, str]) => ({
					str,
					transform: [12, 0, 0, 12, x, y],
					width: str.length * 6,
					height: 12,
					fontName: "f1",
				})),
			}),
		});
		const textOf = async (lines: [number, number, string][]) => {
			const { extractPageText } = await import("../parsers/pdf");
			return extractPageText(at(lines) as never);
		};
		const full = "a line of words that runs to the right margin of it";

		it.each([
			["1.5", 21],
			["double", 28],
		])("keeps the lines of a paragraph at %s spacing together", async (_name, step) => {
			const text = await textOf([
				[72, 700, full],
				[72, 700 - step, full],
				[72, 700 - 2 * step, "ends here."],
				[72, 700 - 3 * step, full],
				[72, 700 - 4 * step, full],
				[72, 700 - 4 * step - step * 1.5, full],
				[72, 700 - 5 * step - step * 1.5, full],
			]);
			expect(text.split("\n\n")).toEqual([
				`${full} ${full} ends here.`,
				`${full} ${full}`,
				`${full} ${full}`,
			]);
		});

		it("keeps the rows of a contents page and indented paragraphs apart", async () => {
			const titles = ["Chapter One", "Chapter Two", "Chapter Three"];
			const columns = await textOf(
				titles.flatMap((title, i): [number, number, string][] => [
					[72, 700 - i * 21, title],
					[440, 700 - i * 21, `${i + 1}5`],
				]),
			);
			expect(columns.split("\n\n")).toEqual(titles.map((title, i) => `${title} ${i + 1}5`));
			const dots = await textOf(
				titles.map((title, i) => [72, 700 - i * 21, `${title} ${".".repeat(40)} ${i + 1}5`]),
			);
			expect(dots.split("\n\n")).toHaveLength(3);
			const indented = await textOf([
				[90, 700, full],
				[72, 679, `${full} ends.`],
				[90, 658, full],
				[72, 637, full],
			]);
			expect(indented.split("\n\n")).toEqual([`${full} ${full} ends.`, `${full} ${full}`]);
		});

		it("still parts short single lines at that spacing, and paragraphs of normally spaced text", async () => {
			const list = await textOf([
				[72, 700, full],
				[72, 679, "Apples."],
				[72, 658, "Pears."],
				[72, 637, "Plums."],
			]);
			expect(list.split("\n\n")).toEqual([`${full} Apples.`, "Pears.", "Plums."]);
			const dialogue = await textOf([
				[72, 700, full],
				[72, 686, full],
				[72, 665, full],
				[72, 644, full],
				[72, 623, full],
				[72, 609, full],
			]);
			expect(dialogue.split("\n\n")).toHaveLength(4);
		});
	});

	it("imports the board manual in the repo as on pdf.js 5.6", async () => {
		const file = fileURLToPath(
			new URL("../../../../apps/esp32/etc/CBAA0036-047_UK.pdf", import.meta.url),
		);
		const bytes = fs.readFileSync(file);
		const opened = await openPdf({
			data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
		});
		const { extractPageText } = await import("../parsers/pdf");
		const texts: string[] = [];
		for (let i = 1; i <= Math.min(opened.doc.numPages, 20); i++) {
			texts.push(await extractPageText(await opened.doc.getPage(i)));
		}
		await opened.close();
		expect(wordPrint(texts.join("\n\n"))).toEqual({ words: 602, sha: "3f4328626615d27f" });
	});

	it("reads Japanese text in a CMap font from local data files, with no network", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const payload = await parse(cjk, offlineAssets);
		expect(payload.content).toBe("吾輩は猫である。 名前はまだ無い。");
		expect(wordPrint(payload.content)).toEqual({ words: 2, sha: "c886424a2055a4e6" });
		expect(fetchSpy).not.toHaveBeenCalled();
		fetchSpy.mockRestore();
	});

	it("reads a standard-font file the same with its font data read from local files", async () => {
		const fsp = process.getBuiltinModule("fs/promises");
		const readFile = vi.spyOn(fsp, "readFile");
		const fontReads = () =>
			readFile.mock.calls.filter(([url]) => String(url).includes("/standard_fonts/")).length;
		const withAssets = await parse(latin, offlineAssets);
		expect(fontReads()).toBeGreaterThan(0);
		readFile.mockClear();
		const without = await parse(latin);
		expect(fontReads()).toBe(0);
		readFile.mockRestore();
		expect(withAssets.content).toBe(without.content);
	});

	it("keeps the same file as its pages without the CMaps, since it then has no text", async () => {
		const book = await parse(cjk);
		expect(book.content).toBe("");
		expect(book.pageCount).toBeGreaterThan(0);
	});

	it("names a file that is not a PDF as damaged", async () => {
		const junk = new TextEncoder().encode("%PDF-1.7\nnot really").buffer as ArrayBuffer;
		await expect(openPdf({ data: junk })).rejects.toThrow("PDF_DAMAGED");
	});
});

describe("a page session over a byte source", () => {
	const pages = Array.from({ length: 6 }, (_, i) => [[`Page ${i + 1} text.`]]);
	const book = buildPdf({ pages });

	it("reads ranges through the source instead of the whole file", async () => {
		const source = memorySource(book);
		const session = await openPdfSession({ bytes: source });
		const { extractPageText } = await import("../parsers/pdf");
		expect(await extractPageText(await session.page(3))).toBe("Page 3 text.");
		expect(source.reads.length).toBeGreaterThan(0);
		await session.close();
	});

	it("reopens past its byte budget and loads the current page before the one asked for", async () => {
		const real = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfjsModuleLike;
		const calls: string[] = [];
		const loadPdfjs = async (): Promise<PdfjsModuleLike> => ({
			...real,
			getDocument(params) {
				calls.push("open");
				const task = real.getDocument(params);
				const promise = task.promise.then((doc) => {
					const pdf = doc as { getPage(n: number): Promise<unknown> };
					const getPage = pdf.getPage.bind(pdf);
					pdf.getPage = (n) => {
						calls.push(`page ${n}`);
						return getPage(n);
					};
					return doc;
				});
				return {
					promise,
					destroy: () => {
						calls.push("destroy");
						return task.destroy?.() ?? Promise.resolve();
					},
				};
			},
		});
		const onReopen = vi.fn(() => calls.push("reopened"));
		// Page 3's text runs past one range, so reading it reads bytes the open did not.
		const long = pages.map((page, i) =>
			i === 2 ? [[`Page 3 text. ${"x".repeat(2 ** 17)}`]] : page,
		);
		const session = await openPdfSession(
			{ bytes: memorySource(buildPdf({ pages: long })) },
			{ loadPdfjs, reopenAfterBytes: 1, onReopen },
		);
		const { extractPageText } = await import("../parsers/pdf");
		expect(await extractPageText(await session.page(3))).toMatch(/^Page 3 text\./);
		session.setCurrentPage(4);
		calls.length = 0;
		expect(await extractPageText(await session.page(5))).toBe("Page 5 text.");
		expect(calls).toEqual(["destroy", "open", "page 4", "reopened", "page 5"]);
		expect(onReopen).toHaveBeenCalledWith(4);
		await session.close();
	});
});

describe("the last page of a long PDF", () => {
	const filler = "Filler words to give each page some weight in the file. ".repeat(20);
	const pages = Array.from({ length: 1500 }, (_, i) => [[`Page ${i + 1} text.`, filler]]);
	const book = buildPdf({ pages, fanout: 16 });

	const open = async (pageNumber: number) => {
		const source = memorySource(book);
		const session = await openPdfSession({ bytes: source });
		const { extractPageText } = await import("../parsers/pdf");
		const text = await extractPageText(await session.page(pageNumber));
		await session.close();
		return { text, bytes: source.reads.reduce((sum, n) => sum + n, 0) };
	};

	it("opens reading about as little as the first, a small part of the file", async () => {
		const first = await open(1);
		const last = await open(pages.length);
		expect(last.text).toMatch(/^Page 1500 text\./);
		expect(book.byteLength).toBeGreaterThan(1_500_000);
		expect(last.bytes).toBeLessThan(book.byteLength / 4);
		expect(last.bytes).toBeLessThan(first.bytes * 2 + 64 * 1024);
	});
});

describe("an import from a stored file read by ranges", () => {
	it("extracts the same text as from memory, and keeps no original: the stored file is it", async () => {
		const pages = Array.from({ length: 6 }, (_, i) => [[`Page ${i + 1} text.`]]);
		const book = buildPdf({ title: "Ranged", pages });
		const source = memorySource(book);
		const ranged = await pdfParser.parse({ kind: "range", source, fileName: "a.pdf" });
		const inMemory = await parse(book);
		expect(ranged.content).toBe(inMemory.content);
		expect(ranged.title).toBe("Ranged");
		expect(ranged.original).toBeNull();
		expect(inMemory.original?.bytes).toBe(book);
		expect(source.reads.length).toBeGreaterThan(0);
	});
});

describe.each([
	["legacy", pdfParser],
	["book-format", pdfFormatParser],
])("a page-book-only import, as a streamed one runs (%s importer)", (_, parser) => {
	it("keeps a scan read by ranges as its pages, with its title and page count", async () => {
		const scan = buildPdf({ title: "Scan", pages: Array.from({ length: 40 }, () => []) });
		const book = await parser.parse(
			{ kind: "range", source: memorySource(scan), fileName: "s.pdf" },
			undefined,
			{ pageBookOnly: true },
		);
		expect(book.pageCount).toBe(40);
		expect(book.content).toBe("");
		expect(book.title).toBe("Scan");
		expect(book.original).toBeNull();
	});

	it("refuses a PDF with text on its first pages, so the caller reads it whole", async () => {
		await expect(
			parser.parse({ kind: "bytes", bytes: latin, fileName: "a.pdf" }, undefined, {
				pageBookOnly: true,
			}),
		).rejects.toThrow("PDF_HAS_TEXT");
	});
});
