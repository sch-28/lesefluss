import { afterEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn() }));
vi.mock("@/services/book-import/sources/read-file", () => ({
	MAX_IMPORT_BYTES: 1000,
	readOriginalFile: io.read,
}));
vi.mock("@lesefluss/book-import/pdf/session", () => ({ openPdfSession: io.open }));
vi.mock("@/services/book-import/pdf-assets", () => ({ pdfAssetUrls: () => ({}) }));

const { openPdfPages, PagesOpenFailure } = await import("../pdf-pages");
const { isHeld } = await import("@/services/originals/locks");

afterEach(() => vi.clearAllMocks());

const reasonOf = (promise: Promise<unknown>) =>
	promise.then(
		() => "opened",
		(err) => (err instanceof PagesOpenFailure ? err.reason : `not a PagesOpenFailure: ${err}`),
	);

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
		expect(await reasonOf(openPdfPages("books/a.pdf"))).toBe("unreadable");

		io.read.mockResolvedValue(new ArrayBuffer(10));
		for (const [code, reason] of [
			["PDF_ENCRYPTED", "encrypted"],
			["PDF_DAMAGED", "damaged"],
			["PDF_TOO_LARGE", "too-large"],
			["PDF_DAMAGED_TOO_LARGE", "too-large"],
			["something else", "unreadable"],
		]) {
			io.open.mockRejectedValueOnce(new Error(code));
			expect(await reasonOf(openPdfPages("books/a.pdf"))).toBe(reason);
		}
	});

	it("refuses a file over the import cap before pdf.js sees it", async () => {
		io.read.mockResolvedValue(new ArrayBuffer(1001));
		expect(await reasonOf(openPdfPages("books/big.pdf"))).toBe("too-large");
		expect(io.open).not.toHaveBeenCalled();
	});

	it("keeps the original from the sweep while the book is open, and only then", async () => {
		io.read.mockResolvedValue(new ArrayBuffer(10));
		io.open.mockResolvedValueOnce({
			numPages: 1,
			setCurrentPage() {},
			page: async () => fakePage(),
			close: async () => {},
		});
		const pages = await openPdfPages("originals/abc.pdf");
		expect(isHeld("abc.pdf")).toBe(true);
		await pages.close();
		expect(isHeld("abc.pdf")).toBe(false);

		io.open.mockRejectedValueOnce(new Error("PDF_DAMAGED"));
		await reasonOf(openPdfPages("originals/abc.pdf"));
		expect(isHeld("abc.pdf"), "a failed open lets go at once").toBe(false);
	});

	it("lets go of the file's bytes once pdf.js holds them", async () => {
		io.read.mockResolvedValue(new ArrayBuffer(10));
		const opened: { data: ArrayBuffer }[] = [];
		io.open.mockImplementation(async (s) => {
			opened.push(s);
			return {
				numPages: 2,
				setCurrentPage() {},
				page: async () => fakePage(),
				close: async () => {},
			};
		});
		await openPdfPages("books/a.pdf");
		expect(opened[0].data.byteLength).toBe(0);
	});

	it.each([Number.POSITIVE_INFINITY, 0])("refuses a page whose side measures %s", async (side) => {
		io.read.mockResolvedValue(new ArrayBuffer(10));
		const page = { ...fakePage(), getViewport: () => ({ width: side, height: 792 }) };
		io.open.mockResolvedValue({
			numPages: 1,
			setCurrentPage: vi.fn(),
			page: async () => page,
			close: async () => {},
		});
		const pages = await openPdfPages("books/a.pdf");
		await expect(pages.measure(0)).rejects.toThrow("PDF_PAGE_SIZE");
		expect(pages.size(0)).toBeNull();
	});

	it("measures a page, draws it on white, and frees the canvas and the page on release", async () => {
		io.read.mockResolvedValue(new ArrayBuffer(10));
		const page = fakePage();
		io.open.mockResolvedValue({
			numPages: 3,
			setCurrentPage: vi.fn(),
			page: async () => page,
			close: async () => {},
		});
		const pages = await openPdfPages("books/a.pdf");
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

	it("cancels the render when the draw is aborted", async () => {
		io.read.mockResolvedValue(new ArrayBuffer(10));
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
		const pages = await openPdfPages("books/a.pdf");
		const abort = new AbortController();
		const drawing = pages.draw(0, 1, abort.signal);
		await new Promise((resolve) => setTimeout(resolve, 0));
		abort.abort();
		await expect(drawing).rejects.toMatchObject({ name: "AbortError" });
		expect(page.task.cancel).toHaveBeenCalled();
		expect(page.cleanup).toHaveBeenCalled();
	});
});
