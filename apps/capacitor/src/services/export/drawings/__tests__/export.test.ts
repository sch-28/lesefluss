import { bytesSource } from "@lesefluss/book-import/comic/archive";
import { buildCbz, pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../../test/book-fixture";

const state = vi.hoisted(() => ({
	isWeb: false,
	marks: vi.fn(),
	open: vi.fn(),
	release: vi.fn(),
	pdfWithMarks: vi.fn(),
	comicWithMarks: vi.fn(),
	writeFile: vi.fn(),
	appendFile: vi.fn(),
	deleteFile: vi.fn(),
	getUri: vi.fn(),
	share: vi.fn(),
	download: vi.fn(),
	toast: { loading: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/utils/platform", () => ({
	get IS_WEB() {
		return state.isWeb;
	},
}));
vi.mock("@capacitor/filesystem", () => ({
	Directory: { Cache: "CACHE" },
	Filesystem: {
		writeFile: state.writeFile,
		appendFile: state.appendFile,
		deleteFile: state.deleteFile,
		getUri: state.getUri,
	},
}));
vi.mock("@capacitor/share", () => ({ Share: { share: state.share } }));
vi.mock("@/components/toast", () => ({ toast: state.toast }));
vi.mock("@/services/db/queries/page-marks", () => ({ getPageMarksByBook: state.marks }));
vi.mock("@/services/originals", () => ({ openOriginal: state.open }));
vi.mock("@/services/originals/locks", () => ({ holdOriginal: () => state.release }));
vi.mock("../../index", () => ({ downloadBlob: state.download }));
vi.mock("../writer", async (importOriginal) => {
	const real = await importOriginal<typeof import("../writer")>();
	return {
		ExportRefusedError: real.ExportRefusedError,
		pdfWithMarks: state.pdfWithMarks,
		comicWithMarks: state.comicWithMarks,
	};
});

const { canExportWithDrawings, EXPORT_MAX_BYTES, exportWithDrawings, exportWithDrawingsToasted } =
	await import("../index");
const { ExportRefusedError } = await import("../writer");
const { FontUnavailableError } = await import("../fonts");

const SHA = "b".repeat(64);
const book = makeBook({
	title: "Notes: Vol/2",
	fileFormat: "pdf",
	positionUnit: "page",
	filePath: `originals/${SHA}.pdf`,
});
const markRow = {
	id: "m1",
	bookId: book.id,
	page: 0,
	kind: "rect",
	color: "blue",
	width: "thin",
	geom: JSON.stringify({ x1: 0, y1: 0, x2: 100, y2: 100 }),
	text: null,
};

function source(size: number) {
	return {
		size,
		read: vi.fn(async (offset: number, length: number) =>
			new Uint8Array(length).fill(offset % 251),
		),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	state.isWeb = false;
	state.marks.mockResolvedValue([markRow]);
	state.open.mockResolvedValue(source(10));
	state.pdfWithMarks.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
	state.writeFile.mockResolvedValue({});
	state.appendFile.mockResolvedValue(undefined);
	state.deleteFile.mockResolvedValue(undefined);
	state.getUri.mockResolvedValue({ uri: "file:///cache/x.pdf" });
	state.share.mockResolvedValue({});
});

describe("exportWithDrawings (LESE-297.5)", () => {
	it("offers itself only for a PDF or comic kept on this device", () => {
		expect(canExportWithDrawings(book)).toBe(true);
		expect(canExportWithDrawings({ filePath: `originals/${SHA}.CBZ` })).toBe(true);
		expect(canExportWithDrawings({ filePath: `originals/${SHA}.epub` })).toBe(false);
		expect(canExportWithDrawings({ filePath: null })).toBe(false);
	});

	it("says why when there is nothing to export", async () => {
		await expect(exportWithDrawings({ ...book, filePath: null })).resolves.toBe("missing");
		await expect(exportWithDrawings({ ...book, filePath: `originals/${SHA}.cbr` })).resolves.toBe(
			"unsupported",
		);
		state.marks.mockResolvedValue([]);
		await expect(exportWithDrawings(book)).resolves.toBe("no-marks");
		state.marks.mockResolvedValue([markRow]);
		state.open.mockRejectedValue(new Error("gone"));
		await expect(exportWithDrawings(book)).resolves.toBe("missing");
		expect(state.share).not.toHaveBeenCalled();
	});

	it("reads the whole original and shares the written PDF under its own name on Android", async () => {
		const original = source(9 * 1024 * 1024);
		state.open.mockResolvedValue(original);
		await expect(exportWithDrawings(book)).resolves.toBe("exported");
		expect(original.read).toHaveBeenCalledTimes(3);
		expect(state.pdfWithMarks.mock.calls[0][0]).toHaveLength(9 * 1024 * 1024);
		expect(state.pdfWithMarks.mock.calls[0][1]).toEqual([
			{ page: 0, shape: expect.objectContaining({ kind: "rect" }) },
		]);
		expect(state.writeFile).toHaveBeenCalledWith({
			path: "Notes  Vol 2 with drawings.pdf",
			directory: "CACHE",
			data: "JVBERg==",
		});
		expect(state.share).toHaveBeenCalledWith({
			files: ["file:///cache/x.pdf"],
			dialogTitle: "Export with drawings",
		});
		expect(state.release).toHaveBeenCalled();
	});

	it("writes a large PDF in pieces whose base64 joins up", async () => {
		const written = new Uint8Array(7 * 1024 * 1024).map((_, i) => i % 256);
		state.pdfWithMarks.mockResolvedValue(written);
		await exportWithDrawings(book);
		const pieces = [
			state.writeFile.mock.calls[0][0].data,
			...state.appendFile.mock.calls.map((call) => call[0].data),
		];
		expect(pieces).toHaveLength(3);
		expect(Buffer.from(pieces.join(""), "base64").equals(Buffer.from(written))).toBe(true);
	});

	it("deletes a half-written copy and shares nothing when writing fails", async () => {
		state.pdfWithMarks.mockResolvedValue(new Uint8Array(4 * 1024 * 1024));
		state.appendFile.mockRejectedValue(new Error("disk full"));
		await expect(exportWithDrawings(book)).rejects.toThrow("disk full");
		expect(state.deleteFile).toHaveBeenLastCalledWith({
			path: "Notes  Vol 2 with drawings.pdf",
			directory: "CACHE",
		});
		expect(state.share).not.toHaveBeenCalled();
		expect(state.release).toHaveBeenCalled();
	});

	it("is dismissed when the share sheet is cancelled", async () => {
		state.share.mockRejectedValue(new Error("Share canceled"));
		await expect(exportWithDrawings(book)).resolves.toBe("dismissed");
	});

	it("refuses an original over the cap without reading it", async () => {
		const big = source(EXPORT_MAX_BYTES + 1);
		state.open.mockResolvedValue(big);
		await expect(exportWithDrawings(book)).resolves.toBe("too-large");
		expect(big.read).not.toHaveBeenCalled();
		expect(state.pdfWithMarks).not.toHaveBeenCalled();
	});

	it("maps an encrypted file and an unreachable font to their reasons, sharing nothing", async () => {
		state.pdfWithMarks.mockRejectedValue(new ExportRefusedError("encrypted"));
		await expect(exportWithDrawings(book)).resolves.toBe("encrypted");
		state.pdfWithMarks.mockRejectedValue(new FontUnavailableError("noto-sans-sc"));
		await expect(exportWithDrawings(book)).resolves.toBe("fonts-offline");
		expect(state.writeFile).not.toHaveBeenCalled();
		expect(state.share).not.toHaveBeenCalled();
	});

	it("refuses a comic whose archive or page is too large, sharing nothing", async () => {
		const cbz = await buildCbz({ entries: [{ name: "1.png", data: pngHeader(10, 20) }] });
		const comicBook = { ...book, filePath: `originals/${SHA}.cbz` };
		for (const message of ["COMIC_PAGE_TOO_LARGE", "IMPORT_TOO_LARGE"]) {
			state.open.mockResolvedValue(bytesSource(cbz));
			state.comicWithMarks.mockRejectedValueOnce(new Error(message));
			await expect(exportWithDrawings(comicBook)).resolves.toBe("too-large");
		}
		state.open.mockResolvedValue(bytesSource(cbz));
		state.comicWithMarks.mockRejectedValueOnce(new Error("COMIC_ENCRYPTED"));
		await expect(exportWithDrawings(comicBook)).resolves.toBe("encrypted");
		expect(state.share).not.toHaveBeenCalled();
	});

	it("exports a comic's pages, each read from the archive", async () => {
		const cbz = await buildCbz({
			entries: [
				{ name: "1.png", data: pngHeader(10, 20) },
				{ name: "2.png", data: pngHeader(10, 20) },
			],
		});
		state.open.mockResolvedValue(bytesSource(cbz));
		state.comicWithMarks.mockResolvedValue(new Uint8Array([37]));
		await expect(exportWithDrawings({ ...book, filePath: `originals/${SHA}.cbz` })).resolves.toBe(
			"exported",
		);
		const [pages] = state.comicWithMarks.mock.calls[0];
		expect(pages.count).toBe(2);
		expect(await pages.read(1)).toEqual(pngHeader(10, 20));
		expect(state.pdfWithMarks).not.toHaveBeenCalled();
	});

	it("downloads the PDF on the web and the desktop", async () => {
		state.isWeb = true;
		await expect(exportWithDrawings(book)).resolves.toBe("exported");
		expect(state.download).toHaveBeenCalledWith(
			expect.any(Blob),
			"Notes  Vol 2 with drawings.pdf",
			"application/pdf",
		);
		expect(state.writeFile).not.toHaveBeenCalled();
	});
});

describe("exportWithDrawingsToasted", () => {
	it("tells the reason in the progress toast's place, and keeps the app going on an error", async () => {
		state.pdfWithMarks.mockRejectedValue(new ExportRefusedError("encrypted"));
		await exportWithDrawingsToasted(book);
		expect(state.toast.loading).toHaveBeenCalledWith(expect.any(String), {
			id: `export-drawings-${book.id}`,
		});
		expect(state.toast.error).toHaveBeenCalledWith(expect.stringContaining("protected"), {
			id: `export-drawings-${book.id}`,
		});
		state.pdfWithMarks.mockRejectedValue(new Error("boom"));
		await expect(exportWithDrawingsToasted(book)).resolves.toBeUndefined();
		expect(state.toast.error).toHaveBeenLastCalledWith("Couldn't export the file", {
			id: `export-drawings-${book.id}`,
		});
	});

	it("drops the progress toast once the share sheet has the file", async () => {
		await exportWithDrawingsToasted(book);
		expect(state.toast.dismiss).toHaveBeenCalledWith(`export-drawings-${book.id}`);
	});

	it("ignores a second export of the same book while the first runs", async () => {
		await Promise.all([exportWithDrawingsToasted(book), exportWithDrawingsToasted(book)]);
		expect(state.pdfWithMarks).toHaveBeenCalledTimes(1);
		await exportWithDrawingsToasted(book);
		expect(state.pdfWithMarks).toHaveBeenCalledTimes(2);
	});
});
