import { describe, expect, it, vi } from "vitest";
import { pdfParser } from "../parsers/pdf";
import { pdfFormatParser } from "../parsers/pdf-format";
import { openPdf } from "../pdf/open";
import { PDF_MAX_BYTES, PDF_MAX_RANGE_BYTES, UNTRUSTED_PDF_SETTINGS } from "../pdf/settings";
import { probeBookMetadata } from "../probe";
import type { PdfAssets, PdfDataRangeTransportLike, PdfjsModuleLike } from "../types";

const assets: PdfAssets = {
	cMapUrl: "https://app.test/pdfjs/cmaps/",
	standardFontDataUrl: "https://app.test/pdfjs/standard_fonts/",
	wasmUrl: "https://app.test/pdfjs/wasm/",
	iccUrl: "https://app.test/pdfjs/iccs/",
};

const bytesOf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

/** A one-page document whose page says "Hello"; records what each open was given. */
function recordingPdfjs(open: () => Promise<unknown> = async () => helloDoc()) {
	const params: Record<string, unknown>[] = [];
	const destroyed = vi.fn(async () => undefined);
	const pdfjs: PdfjsModuleLike = {
		getDocument(p) {
			params.push(p);
			return { promise: open(), destroy: destroyed };
		},
	};
	return { pdfjs, params, destroyed };
}

function helloDoc() {
	return {
		numPages: 1,
		getMetadata: async () => ({ info: { Title: "Hello" } }),
		getOutline: async () => [],
		getPage: async () => ({
			getTextContent: async () => ({
				items: [{ str: "Hello", transform: [12, 0, 0, 12, 72, 720], height: 12, hasEOL: false }],
			}),
			getViewport: () => ({ width: 100, height: 100 }),
			cleanup: () => true,
		}),
	};
}

function failingWith(name: string) {
	return async () => {
		throw Object.assign(new Error(name), { name });
	};
}

describe("UNTRUSTED_PDF_SETTINGS", () => {
	it("keeps eval, XFA forms and the browser image decoder off", () => {
		expect(UNTRUSTED_PDF_SETTINGS).toMatchObject({
			isEvalSupported: false,
			enableXfa: false,
			isImageDecoderSupported: false,
			disableWorkerRendering: true,
		});
		expect(Object.isFrozen(UNTRUSTED_PDF_SETTINGS)).toBe(true);
		expect(Object.keys(UNTRUSTED_PDF_SETTINGS)).not.toContain("enableScripting");
	});

	it("wins over anything a caller passes", async () => {
		const { pdfjs, params } = recordingPdfjs();
		const hostile = { ...assets, isEvalSupported: true, enableXfa: true } as PdfAssets;
		await openPdf({ data: bytesOf("%PDF-1.7") }, { loadPdfjs: async () => pdfjs, assets: hostile });
		expect(params[0]).toMatchObject({ isEvalSupported: false, enableXfa: false });
	});
});

describe("every PDF caller opens through openPdf", () => {
	const input = { kind: "bytes" as const, bytes: bytesOf("%PDF-1.7"), fileName: "a.pdf" };
	const callers: [
		string,
		(o: { loadPdfjs: () => Promise<PdfjsModuleLike> }) => Promise<unknown>,
	][] = [
		["the legacy importer", (o) => pdfParser.parse(input, undefined, { ...o, pdfAssets: assets })],
		[
			"the book-format importer",
			(o) => pdfFormatParser.parse(input, undefined, { ...o, pdfAssets: assets, bookFormat: {} }),
		],
		["the folder-scan probe", (o) => probeBookMetadata(input, { ...o, pdfAssets: assets })],
	];

	it.each(callers)("%s passes the untrusted settings and the assets", async (_name, run) => {
		const { pdfjs, params, destroyed } = recordingPdfjs();
		await run({ loadPdfjs: async () => pdfjs });
		expect(params).toHaveLength(1);
		expect(params[0]).toMatchObject({ ...UNTRUSTED_PDF_SETTINGS, ...assets });
		expect(destroyed).toHaveBeenCalled();
	});
});

describe("openPdf names what went wrong", () => {
	it.each([
		["PasswordException", "PDF_ENCRYPTED"],
		["InvalidPDFException", "PDF_DAMAGED"],
		["UnknownErrorException", "PDF_DAMAGED"],
	])("%s becomes %s", async (name, code) => {
		const { pdfjs, destroyed } = recordingPdfjs(failingWith(name));
		await expect(
			openPdf({ data: bytesOf("%PDF-1.7") }, { loadPdfjs: async () => pdfjs }),
		).rejects.toThrow(code);
		expect(destroyed).toHaveBeenCalled();
	});

	it("passes any other error on unchanged", async () => {
		const { pdfjs } = recordingPdfjs(failingWith("TypeError"));
		await expect(
			openPdf({ data: bytesOf("%PDF-1.7") }, { loadPdfjs: async () => pdfjs }),
		).rejects.toMatchObject({ name: "TypeError" });
	});

	it("refuses a file over the cap before loading pdf.js", async () => {
		const loadPdfjs = vi.fn();
		const huge = { byteLength: PDF_MAX_BYTES + 1 } as ArrayBuffer;
		await expect(openPdf({ data: huge }, { loadPdfjs })).rejects.toThrow("PDF_TOO_LARGE");
		const read = vi.fn();
		await expect(
			openPdf({ bytes: { size: PDF_MAX_BYTES + 1, read } }, { loadPdfjs }),
		).rejects.toThrow("PDF_TOO_LARGE");
		expect(loadPdfjs).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	});
});

describe("a ranged open", () => {
	/** A pdf.js stand-in that asks for one range, then waits until it arrives or the task dies. */
	function rangedPdfjs(range: [number, number]) {
		let transport: PdfDataRangeTransportLike | null = null;
		let settle: { resolve(v: unknown): void; reject(e: unknown): void } | null = null;
		const destroy = vi.fn(async () => settle?.reject(new Error("Loading aborted")));
		class Transport {
			constructor(readonly length: number) {}
			onDataRange(_begin: number, chunk: Uint8Array) {
				settle?.resolve({ ...helloDoc(), chunk });
			}
			requestDataRange(_begin: number, _end: number) {}
			abort() {}
		}
		const pdfjs: PdfjsModuleLike = {
			PDFDataRangeTransport: Transport,
			getDocument(p) {
				transport = p.range as PdfDataRangeTransportLike;
				const promise = new Promise((resolve, reject) => {
					settle = { resolve, reject };
				});
				transport.requestDataRange(...range);
				return { promise, destroy };
			},
		};
		return { pdfjs, destroy };
	}

	it("hands each read to pdf.js and counts its bytes", async () => {
		const { pdfjs } = rangedPdfjs([0, 4]);
		const onBytesRead = vi.fn();
		const read = vi.fn(async (_o: number, length: number) => new Uint8Array(length));
		const opened = await openPdf(
			{ bytes: { size: 1000, read } },
			{ loadPdfjs: async () => pdfjs, onBytesRead },
		);
		expect(read).toHaveBeenCalledWith(0, 4);
		expect(onBytesRead).toHaveBeenCalledWith(4);
		await expect(opened.guard(Promise.resolve(1))).resolves.toBe(1);
	});

	it("refuses one range over the limit as damaged and too large", async () => {
		const { pdfjs, destroy } = rangedPdfjs([0, PDF_MAX_RANGE_BYTES + 1]);
		const read = vi.fn();
		await expect(
			openPdf({ bytes: { size: PDF_MAX_RANGE_BYTES * 2, read } }, { loadPdfjs: async () => pdfjs }),
		).rejects.toThrow("PDF_DAMAGED_TOO_LARGE");
		expect(read).not.toHaveBeenCalled();
		expect(destroy).toHaveBeenCalled();
	});

	it("reports a failed read", async () => {
		const { pdfjs } = rangedPdfjs([0, 4]);
		const read = vi.fn(async () => {
			throw new Error("gone");
		});
		await expect(
			openPdf({ bytes: { size: 1000, read } }, { loadPdfjs: async () => pdfjs }),
		).rejects.toThrow("FILE_READ_FAILED");
	});
});

describe("a document on a worker of its own", () => {
	function withWorkers(open?: () => Promise<unknown>) {
		const recorded = recordingPdfjs(open);
		const workers: { port: unknown; destroy: ReturnType<typeof vi.fn> }[] = [];
		recorded.pdfjs.PDFWorker = {
			create({ port }) {
				const worker = { port, destroy: vi.fn() };
				workers.push(worker);
				return worker;
			},
		};
		const ports: { terminate: ReturnType<typeof vi.fn> }[] = [];
		const ownWorker = () => {
			const port = { terminate: vi.fn() };
			ports.push(port);
			return port as unknown as Worker;
		};
		return { ...recorded, workers, ports, ownWorker };
	}

	it("opens on that worker and ends it when the document closes", async () => {
		const { pdfjs, params, destroyed, workers, ports, ownWorker } = withWorkers();
		const opened = await openPdf(
			{ data: bytesOf("%PDF-1.7") },
			{ loadPdfjs: async () => pdfjs, ownWorker },
		);
		expect(workers).toHaveLength(1);
		expect(workers[0].port).toBe(ports[0]);
		expect(params[0].worker).toBe(workers[0]);
		expect(ports[0].terminate).not.toHaveBeenCalled();

		await opened.close();
		expect(destroyed).toHaveBeenCalled();
		expect(workers[0].destroy).toHaveBeenCalled();
		expect(ports[0].terminate).toHaveBeenCalled();
	});

	it("ends it when the document fails to open", async () => {
		const { pdfjs, ports, ownWorker } = withWorkers(failingWith("InvalidPDFException"));
		await expect(
			openPdf({ data: bytesOf("%PDF-1.7") }, { loadPdfjs: async () => pdfjs, ownWorker }),
		).rejects.toThrow("PDF_DAMAGED");
		expect(ports[0].terminate).toHaveBeenCalled();
	});

	it("starts none and refuses where pdf.js cannot take a worker", async () => {
		const { pdfjs, params, ports, ownWorker } = withWorkers();
		delete pdfjs.PDFWorker;
		await expect(
			openPdf({ data: bytesOf("%PDF-1.7") }, { loadPdfjs: async () => pdfjs, ownWorker }),
		).rejects.toThrow("PDF_WORKER_UNSUPPORTED");
		expect(params).toHaveLength(0);
		expect(ports).toHaveLength(0);
	});

	it("leaves the shared worker to pdf.js without one", async () => {
		const { pdfjs, params } = recordingPdfjs();
		await openPdf({ data: bytesOf("%PDF-1.7") }, { loadPdfjs: async () => pdfjs });
		expect(params[0]).not.toHaveProperty("worker");
	});
});
