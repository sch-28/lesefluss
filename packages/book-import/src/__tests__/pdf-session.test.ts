// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { openPdf } from "../pdf/open";
import { openPdfSession, PageCache } from "../pdf/session";
import { PDF_MAX_RANGE_BYTES } from "../pdf/settings";
import { buildPdf } from "../test-fixtures/build-pdf";
import type { PdfjsModuleLike } from "../types";

const page = () => ({ cleanup: vi.fn() });
/** Each page's text runs past one range, so reading it reads bytes the open did not. */
const longPage = (text: string) => [[`${text} ${"x".repeat(2 ** 17)}`]];

describe("PageCache", () => {
	it("cleans up the least recently used page once it holds more than its limit", () => {
		const cache = new PageCache<ReturnType<typeof page>>(16);
		const pages = Array.from({ length: 17 }, page);
		pages.slice(0, 16).forEach((p, i) => {
			cache.put(i + 1, p);
		});
		cache.get(1);
		cache.put(17, pages[16]);
		expect(pages[1].cleanup).toHaveBeenCalledOnce();
		expect(pages[0].cleanup).not.toHaveBeenCalled();
		expect(cache.get(2)).toBeUndefined();
		expect(cache.get(1)).toBe(pages[0]);
	});

	it("forgets its pages on clear without cleaning them", () => {
		const cache = new PageCache<ReturnType<typeof page>>(2);
		const p = page();
		cache.put(1, p);
		cache.clear();
		expect(cache.get(1)).toBeUndefined();
		expect(p.cleanup).not.toHaveBeenCalled();
	});
});

describe("a damaged ranged PDF", () => {
	it("is refused as damaged and too large when pdf.js asks for most of it at once", async () => {
		// A wrong startxref makes pdf.js read everything between the first and last chunk in one go.
		const text = new TextDecoder("latin1").decode(buildPdf({ pages: [[["Lost xref."]]] }));
		const head = new TextEncoder().encode(text.slice(0, text.indexOf("xref")));
		const tail = new TextEncoder().encode("\nstartxref\n123\n%%EOF\n");
		const size = PDF_MAX_RANGE_BYTES * 2;
		const reads: number[] = [];
		const read = async (offset: number, length: number) => {
			reads.push(length);
			const chunk = new Uint8Array(length);
			if (offset < head.length) chunk.set(head.subarray(offset, offset + length));
			const tailStart = size - tail.length;
			if (offset + length > tailStart) chunk.set(tail, tailStart - offset);
			return chunk;
		};
		await expect(openPdf({ bytes: { size, read } })).rejects.toThrow("PDF_DAMAGED_TOO_LARGE");
		expect(Math.max(...reads)).toBeLessThanOrEqual(PDF_MAX_RANGE_BYTES);
	}, 30_000);
});

describe("a session whose reopen fails", () => {
	it("keeps refusing with the reopen's error instead of reading from the destroyed document", async () => {
		const real = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfjsModuleLike;
		let opens = 0;
		const damaged = Object.assign(new Error("bad"), { name: "InvalidPDFException" });
		const loadPdfjs = async (): Promise<PdfjsModuleLike> => ({
			...real,
			getDocument: (params) =>
				++opens === 1 ? real.getDocument(params) : { promise: Promise.reject(damaged) },
		});
		const data = buildPdf({ pages: [longPage("One."), longPage("Two.")] });
		const read = async (offset: number, length: number) =>
			new Uint8Array(data.slice(offset, offset + length));
		const session = await openPdfSession(
			{ bytes: { size: data.byteLength, read } },
			{ loadPdfjs, reopenAfterBytes: 1 },
		);
		await (await session.page(1)).getTextContent();
		await expect(session.page(2)).rejects.toThrow("PDF_DAMAGED");
		await expect(session.page(1)).rejects.toThrow("PDF_DAMAGED");
		expect(opens).toBe(2);
		await session.close();
	});
});

describe("a session on workers of its own", () => {
	it("ends each document's worker when it reopens, and the last one when it closes", async () => {
		const real = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfjsModuleLike;
		const loadPdfjs = async (): Promise<PdfjsModuleLike> => ({
			...real,
			// pdf.js in Node runs its worker in-thread; the stand-in only records the hand-over.
			getDocument: ({ worker: _, ...params }) => real.getDocument(params),
			PDFWorker: { create: () => ({ destroy() {} }) },
		});
		const ports: { terminate: ReturnType<typeof vi.fn> }[] = [];
		const ownWorker = () => {
			const port = { terminate: vi.fn() };
			ports.push(port);
			return port as unknown as Worker;
		};
		const data = buildPdf({ pages: [longPage("One."), longPage("Two."), longPage("Three.")] });
		const read = async (offset: number, length: number) =>
			new Uint8Array(data.slice(offset, offset + length));
		const session = await openPdfSession(
			{ bytes: { size: data.byteLength, read } },
			{ loadPdfjs, ownWorker, reopenAfterBytes: 1, pageCacheSize: 1 },
		);
		for (const pageNumber of [1, 2, 3]) await (await session.page(pageNumber)).getTextContent();
		expect(ports.length).toBeGreaterThan(1);
		expect(ports.slice(0, -1).every((port) => port.terminate.mock.calls.length > 0)).toBe(true);
		const last = ports[ports.length - 1];
		expect(last.terminate).not.toHaveBeenCalled();
		await session.close();
		expect(last.terminate).toHaveBeenCalled();
	});
});

describe("a session whose open reads more than its reopen threshold", () => {
	it("reopens only after pages read that much, not on every page", async () => {
		const real = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfjsModuleLike;
		let opens = 0;
		const loadPdfjs = async (): Promise<PdfjsModuleLike> => ({
			...real,
			getDocument: (params) => {
				opens++;
				return real.getDocument(params);
			},
		});
		const data = buildPdf({ pages: [longPage("One."), longPage("Two."), longPage("Three.")] });
		const read = async (offset: number, length: number) =>
			new Uint8Array(data.slice(offset, offset + length));
		const session = await openPdfSession(
			{ bytes: { size: data.byteLength, read } },
			{ loadPdfjs, reopenAfterBytes: 2 ** 16 },
		);
		for (const pageNumber of [1, 2, 3]) await session.page(pageNumber);
		expect(opens).toBe(1);
		await session.close();
	});
});
