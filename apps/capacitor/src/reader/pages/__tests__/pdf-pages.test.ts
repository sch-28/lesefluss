import { afterEach, describe, expect, it, vi } from "vitest";
import type { ByteSource } from "@/services/originals/paths";
import { keptFile, type PagesFile } from "../pages-file";

const io = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn() }));
vi.mock("@/services/originals", () => ({ openOriginal: io.read }));
vi.mock("@lesefluss/book-import/pdf/session", () => ({ openPdfSession: io.open }));
vi.mock("@/services/book-import/pdf-assets", () => ({ pdfAssetUrls: () => ({}) }));

const { openPdfPages } = await import("../pdf-pages");
const { PagesOpenFailure } = await import("../page-errors");
const { pageFailReasonOf } = await import("../page-fail");
const { isHeld } = await import("@/services/originals/locks");

afterEach(() => vi.clearAllMocks());

const reasonOf = (promise: Promise<unknown>) =>
	promise.then(
		() => "opened",
		(err) => (err instanceof PagesOpenFailure ? err.reason : `not a PagesOpenFailure: ${err}`),
	);

const SOURCE = { size: 10, read: async () => new Uint8Array() };

function session(numPages: number) {
	return {
		numPages,
		setCurrentPage: vi.fn(),
		page: vi.fn(async () => fakePage()),
		close: vi.fn(async () => {}),
	};
}

function fakePage() {
	const render = { promise: Promise.resolve(), cancel: vi.fn() };
	return {
		getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
		render: vi.fn(() => render),
		cleanup: vi.fn(),
		task: render,
	};
}

describe("opening a PDF's pages", () => {
	it("names each way it can fail", async () => {
		io.read.mockRejectedValueOnce(new Error("FILE_READ_FAILED"));
		expect(await reasonOf(openPdfPages(keptFile("books/a.pdf")))).toBe("unreadable");

		io.read.mockResolvedValue(SOURCE);
		for (const [code, reason] of [
			["FILE_READ_FAILED", "device"],
			["PDF_ENCRYPTED", "encrypted"],
			["PDF_DAMAGED", "damaged"],
			["PDF_TOO_LARGE", "too-large"],
			["PDF_DAMAGED_TOO_LARGE", "too-large"],
			["something else", "unreadable"],
		]) {
			io.open.mockRejectedValueOnce(new Error(code));
			expect(await reasonOf(openPdfPages(keptFile("books/a.pdf")))).toBe(reason);
		}
	});

	it("hands pdf.js the stored file to read by ranges, never the whole file", async () => {
		io.read.mockResolvedValue(SOURCE);
		io.open.mockResolvedValueOnce(session(1));
		const pages = await openPdfPages(keptFile("originals/abc.pdf"));
		expect(io.read).toHaveBeenCalledWith("originals/abc.pdf");
		const handed = io.open.mock.calls[0][0].bytes;
		expect(handed.size).toBe(SOURCE.size);
		await expect(handed.read(0, 4)).resolves.toEqual(new Uint8Array());
		await pages.close();
	});

	it("names a storage that dropped while pdf.js read it, not this device", async () => {
		const streamed: PagesFile = {
			key: "stream:c:a.pdf",
			format: async () => "pdf",
			open: async () => ({
				size: 10,
				read: () => Promise.reject(new Error("SOURCE_UNREACHABLE")),
			}),
			hold: () => () => {},
		};
		const readThenFail = async ({ bytes }: { bytes: ByteSource }) => {
			await bytes.read(0, 4).catch(() => {});
			throw new Error("FILE_READ_FAILED");
		};
		io.open.mockImplementationOnce(readThenFail);
		expect(await reasonOf(openPdfPages(streamed))).toBe("storage");

		const dropped = session(2);
		io.open.mockImplementationOnce(async ({ bytes }: { bytes: ByteSource }) => {
			dropped.page = vi.fn(() => readThenFail({ bytes }));
			return dropped;
		});
		const pages = await openPdfPages(streamed);
		const failure = await pages.measure(0).catch((err: unknown) => err);
		expect(pageFailReasonOf(failure)).toBe("connection");
		await pages.close();
	});

	it("after a failed range read opens the file again for the next page, so Try again works", async () => {
		io.read.mockResolvedValue(SOURCE);
		const broken = session(3);
		broken.page = vi.fn(async () => {
			throw new Error("FILE_READ_FAILED");
		});
		const fresh = session(3);
		io.open.mockResolvedValueOnce(broken).mockResolvedValueOnce(fresh);
		const pages = await openPdfPages(keptFile("originals/abc.pdf"));
		await expect(pages.measure(0)).rejects.toThrow("FILE_READ_FAILED");
		expect(await pages.measure(0)).toEqual({ width: 612, height: 792 });
		expect(broken.close).toHaveBeenCalled();
		expect(io.open).toHaveBeenCalledTimes(2);
		await pages.close();
		expect(fresh.close).toHaveBeenCalled();
	});

	it("keeps its document after a page that is merely broken", async () => {
		io.read.mockResolvedValue(SOURCE);
		const doc = session(2);
		doc.page = vi.fn(async () => {
			throw new Error("PDF_DAMAGED");
		});
		io.open.mockResolvedValueOnce(doc);
		const pages = await openPdfPages(keptFile("originals/abc.pdf"));
		await expect(pages.measure(0)).rejects.toThrow("PDF_DAMAGED");
		await expect(pages.measure(1)).rejects.toThrow("PDF_DAMAGED");
		expect(io.open).toHaveBeenCalledTimes(1);
		await pages.close();
	});

	it("keeps the original from the sweep while the book is open, and only then", async () => {
		io.read.mockResolvedValue(SOURCE);
		io.open.mockResolvedValueOnce({
			numPages: 1,
			setCurrentPage() {},
			page: async () => fakePage(),
			close: async () => {},
		});
		const pages = await openPdfPages(keptFile("originals/abc.pdf"));
		expect(isHeld("abc.pdf")).toBe(true);
		await pages.close();
		expect(isHeld("abc.pdf")).toBe(false);

		io.open.mockRejectedValueOnce(new Error("PDF_DAMAGED"));
		await reasonOf(openPdfPages(keptFile("originals/abc.pdf")));
		expect(isHeld("abc.pdf"), "a failed open lets go at once").toBe(false);
	});

	it.each([Number.POSITIVE_INFINITY, 0])("refuses a page whose side measures %s", async (side) => {
		io.read.mockResolvedValue(SOURCE);
		const page = { ...fakePage(), getViewport: () => ({ width: side, height: 792 }) };
		io.open.mockResolvedValue({
			numPages: 1,
			setCurrentPage: vi.fn(),
			page: async () => page,
			close: async () => {},
		});
		const pages = await openPdfPages(keptFile("books/a.pdf"));
		await expect(pages.measure(0)).rejects.toThrow("PDF_PAGE_SIZE");
		expect(pages.size(0)).toBeNull();
	});

	it("measures a page, draws it on white, and frees the canvas and the page on release", async () => {
		io.read.mockResolvedValue(SOURCE);
		const page = fakePage();
		io.open.mockResolvedValue({
			numPages: 3,
			setCurrentPage: vi.fn(),
			page: async () => page,
			close: async () => {},
		});
		const pages = await openPdfPages(keptFile("books/a.pdf"));
		expect(pages.size(1)).toBeNull();
		expect(await pages.measure(1)).toEqual({ width: 612, height: 792 });
		expect(pages.size(1)).toEqual({ width: 612, height: 792 });
		const drawn = await pages.draw(1, 0.5, new AbortController().signal);
		const canvas = drawn.element as HTMLCanvasElement;
		expect([canvas.width, canvas.height]).toEqual([306, 396]);
		expect(page.render).toHaveBeenCalledWith(expect.objectContaining({ background: "#ffffff" }));
		expect(page.cleanup).toHaveBeenCalled();
		drawn.release();
		expect([canvas.width, canvas.height]).toEqual([0, 0]);
	});

	it("draws only the part asked, at 3x, shifted so that part fills a canvas of its own size (LESE-347)", async () => {
		io.read.mockResolvedValue(SOURCE);
		const page = fakePage();
		io.open.mockResolvedValue({
			numPages: 1,
			setCurrentPage: vi.fn(),
			page: async () => page,
			close: async () => {},
		});
		const pages = await openPdfPages(keptFile("books/a.pdf"));
		const area = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 };
		const drawn = await pages.drawArea?.(0, 3, area, new AbortController().signal);
		if (!drawn) throw new Error("no detail");
		const canvas = drawn.element as HTMLCanvasElement;
		expect([canvas.width, canvas.height]).toEqual([918, 594]);
		expect(page.render).toHaveBeenCalledWith(
			expect.objectContaining({ transform: [1, 0, 0, 1, -459, -1188] }),
		);
		expect(drawn.area).toEqual(area);
		const whole = await pages.draw(0, 1, new AbortController().signal);
		expect(page.render).toHaveBeenLastCalledWith(expect.objectContaining({ transform: undefined }));
		whole.release();
		drawn.release();
	});

	it("cancels the render when the draw is aborted", async () => {
		io.read.mockResolvedValue(SOURCE);
		const page = fakePage();
		let fail: (err: Error) => void = () => {};
		page.task.promise = new Promise((_, reject) => {
			fail = reject;
		});
		page.task.cancel.mockImplementation(() => fail(new Error("RenderingCancelledException")));
		io.open.mockResolvedValue({
			numPages: 1,
			setCurrentPage() {},
			page: async () => page,
			close: async () => {},
		});
		const pages = await openPdfPages(keptFile("books/a.pdf"));
		const abort = new AbortController();
		const drawing = pages.draw(0, 1, abort.signal);
		await new Promise((resolve) => setTimeout(resolve, 0));
		abort.abort();
		await expect(drawing).rejects.toMatchObject({ name: "AbortError" });
		expect(page.task.cancel).toHaveBeenCalled();
		expect(page.cleanup).toHaveBeenCalled();
	});
});
