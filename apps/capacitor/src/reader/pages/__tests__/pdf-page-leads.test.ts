import { afterEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn() }));
vi.mock("@/services/originals", () => ({ openOriginal: io.read }));
vi.mock("@lesefluss/book-import/pdf/session", () => ({ openPdfSession: io.open }));
vi.mock("@/services/book-import/pdf-assets", () => ({ pdfAssetUrls: () => ({}) }));
const ownWorker = vi.hoisted(() => () => ({ terminate() {} }));
vi.mock("@/services/book-import/pdfjs", () => ({
	loadPdfjs: async () => ({}),
	pdfWorkerFactory: async () => ownWorker,
}));
vi.mock("@lesefluss/book-import/parsers/pdf", () => ({
	extractPageText: async (page: { text: string }) => page.text,
	pageLead: (text: string) => text,
}));

const { LEADS_REOPEN_AFTER_BYTES, readPdfPageLeads } = await import("../pdf-page-leads");
const { isHeld } = await import("@/services/originals/locks");

afterEach(() => vi.clearAllMocks());

const SOURCE = { size: 10, read: async () => new Uint8Array() };

describe("reading every page's lead", () => {
	it("runs on a worker of its own, keeps one page and reopens often", async () => {
		io.read.mockResolvedValue(SOURCE);
		const leadSession = {
			numPages: 3,
			page: vi.fn(async (n: number) => ({ text: `lead ${n}` })),
			close: vi.fn(async () => {}),
		};
		io.open.mockResolvedValueOnce(leadSession);
		const seen: number[] = [];
		const leads = await readPdfPageLeads(
			"books/a.pdf",
			(done) => seen.push(done),
			new AbortController().signal,
		);

		expect(leads).toEqual(["lead 1", "lead 2", "lead 3"]);
		expect(seen).toEqual([1, 2, 3]);
		const [, options] = io.open.mock.calls[0];
		expect(options).toMatchObject({
			ownWorker,
			pageCacheSize: 1,
			reopenAfterBytes: LEADS_REOPEN_AFTER_BYTES,
		});
		expect(LEADS_REOPEN_AFTER_BYTES).toBeLessThanOrEqual(32 * 1024 * 1024);
		expect(leadSession.close).toHaveBeenCalledOnce();
		expect(isHeld("books/a.pdf")).toBe(false);
	});

	it("ends its session and lets go of the file when stopped midway", async () => {
		io.read.mockResolvedValue(SOURCE);
		const abort = new AbortController();
		const leadSession = {
			numPages: 3,
			page: vi.fn(async (n: number) => ({ text: `lead ${n}` })),
			close: vi.fn(async () => {}),
		};
		io.open.mockResolvedValueOnce(leadSession);

		const leads = await readPdfPageLeads("books/a.pdf", () => abort.abort(), abort.signal);

		expect(leads).toBeNull();
		expect(leadSession.page).toHaveBeenCalledOnce();
		expect(leadSession.close).toHaveBeenCalledOnce();
		expect(isHeld("books/a.pdf")).toBe(false);
	});

	it("ends its session and lets go of the file when a page fails", async () => {
		io.read.mockResolvedValue(SOURCE);
		const leadSession = {
			numPages: 3,
			page: vi.fn(async () => {
				throw new Error("FILE_READ_FAILED");
			}),
			close: vi.fn(async () => {}),
		};
		io.open.mockResolvedValueOnce(leadSession);

		await expect(
			readPdfPageLeads("books/a.pdf", () => {}, new AbortController().signal),
		).rejects.toThrow("FILE_READ_FAILED");
		expect(leadSession.close).toHaveBeenCalledOnce();
		expect(isHeld("books/a.pdf")).toBe(false);
	});

	it("lets go of the file when the session cannot open", async () => {
		io.read.mockResolvedValue(SOURCE);
		io.open.mockRejectedValueOnce(new Error("PDF_WORKER_UNSUPPORTED"));

		await expect(
			readPdfPageLeads("books/a.pdf", () => {}, new AbortController().signal),
		).rejects.toThrow("PDF_WORKER_UNSUPPORTED");
		expect(isHeld("books/a.pdf")).toBe(false);
	});
});
