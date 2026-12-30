import {
	BOOK_FORMAT_IMPORTER_VERSION,
	type BookPayload,
	IMPORTER_VERSION,
} from "@lesefluss/book-import";
import { emptyImportReport, parseImportReport } from "@lesefluss/book-import/import-report";
import { parseBookMarkup } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: {} }));
vi.mock("../../db/queries", () => ({
	queries: {
		addBookWithContent: vi.fn(async () => {}),
		getBook: vi.fn(async (id: string) => ({ id })),
		updateBook: vi.fn(async () => {}),
		hasLiveCollectionEntries: vi.fn(async () => false),
	},
}));
vi.mock("../../series-collections", () => ({
	applyImportSeriesChoice: vi.fn(async () => {}),
	scheduleCollectionReconcile: vi.fn(async () => {}),
}));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));
vi.mock("../store-images", () => ({ storeBookImages: vi.fn(async () => 0) }));
vi.mock("../../page-maps", () => ({ buildPageMapFor: vi.fn(async () => null) }));
vi.mock("../../social/collection-shares", () => ({ scheduleSharedCopyLinks: vi.fn() }));
vi.mock("../../files/default-place", () => ({ placeNewImport: vi.fn(async () => {}) }));

const { commitBook, recordOriginal } = await import("../commit");
const { placeNewImport } = await import("../../files/default-place");
const { queryClient } = await import("../../query-client");
const { queries } = await import("../../db/queries");
const { storeBookImages } = await import("../store-images");
const { scheduleSharedCopyLinks } = await import("../../social/collection-shares");
const { applyImportSeriesChoice, scheduleCollectionReconcile } = await import(
	"../../series-collections"
);

const payload: BookPayload = {
	content: "body text",
	title: "Leviathan Wakes",
	author: "James S. A. Corey",
	fileFormat: "epub",
};

describe("commitBook", () => {
	beforeEach(() => {
		vi.mocked(scheduleCollectionReconcile).mockClear();
		vi.mocked(applyImportSeriesChoice).mockReset();
	});

	it("reconciles series collections when the import names a series", async () => {
		await commitBook({ ...payload, seriesName: "The Expanse", seriesIndex: 1 }, {});
		expect(scheduleCollectionReconcile).toHaveBeenCalledTimes(1);
	});

	it("leaves series collections alone for a book without a series", async () => {
		await commitBook(payload, {});
		expect(scheduleCollectionReconcile).not.toHaveBeenCalled();
		expect(applyImportSeriesChoice).not.toHaveBeenCalled();
	});

	it("links missing collection entries and shared copies once the background work has stored the fingerprint", async () => {
		vi.mocked(scheduleSharedCopyLinks).mockClear();
		let release = () => {};
		vi.mocked(storeBookImages).mockImplementationOnce(
			() => new Promise<number>((resolve) => (release = () => resolve(1))),
		);
		vi.mocked(queries.hasLiveCollectionEntries).mockClear().mockResolvedValueOnce(true);
		const image = {
			key: "i1",
			mime: "image/png",
			dataUrl: "data:image/png;base64,AA==",
			width: 1,
			height: 1,
			isLineArt: false,
		};
		await commitBook({ ...payload, images: [image] }, {});
		await new Promise((r) => setTimeout(r, 0));
		expect(queries.hasLiveCollectionEntries).not.toHaveBeenCalled();
		expect(scheduleCollectionReconcile).not.toHaveBeenCalled();
		release();
		await vi.waitFor(() => expect(scheduleSharedCopyLinks).toHaveBeenCalledTimes(1));
		expect(scheduleCollectionReconcile).toHaveBeenCalledTimes(1);
	});

	it("skips the link-up when there are no entries", async () => {
		vi.mocked(queries.hasLiveCollectionEntries).mockClear();
		await commitBook(payload, {}, undefined, { awaitBackgroundWork: true });
		await vi.waitFor(() => expect(queries.hasLiveCollectionEntries).toHaveBeenCalled());
		expect(scheduleCollectionReconcile).not.toHaveBeenCalled();
	});

	it("writes the series choice before the reconcile, which must find it", async () => {
		const order: string[] = [];
		vi.mocked(applyImportSeriesChoice).mockImplementation(async () => {
			order.push("choice");
		});
		vi.mocked(scheduleCollectionReconcile).mockImplementationOnce(async () => {
			order.push("reconcile");
		});
		const book = await commitBook(
			{ ...payload, seriesName: "The Expanse", seriesIndex: 1 },
			{},
			undefined,
			{ series: { kind: "none" } },
		);
		expect(applyImportSeriesChoice).toHaveBeenCalledWith(
			book.id,
			{ seriesName: "The Expanse", seriesIndex: 1 },
			{ kind: "none" },
		);
		expect(order).toEqual(["choice", "reconcile"]);
	});

	it("still adds the book when the series choice fails", async () => {
		vi.mocked(applyImportSeriesChoice).mockRejectedValueOnce(new Error("disk full"));
		const book = await commitBook(payload, {}, undefined, {
			series: { kind: "new", name: "Mine", index: 1 },
		});
		expect(book.id).toBeTruthy();
	});
});

describe("commitBook markup", () => {
	it("stores the serialized markup and stamps the book-format importer version", async () => {
		const markup = parseBookMarkup(
			JSON.stringify({
				formatVersion: 1,
				blocks: [{ kind: "paragraph", start: 0, end: 9 }],
				marks: [],
			}),
			"body text",
		);
		if (!markup) throw new Error("fixture markup is invalid");
		vi.mocked(queries.addBookWithContent).mockClear();
		await commitBook({ ...payload, markup }, {});
		const call = vi.mocked(queries.addBookWithContent).mock.calls[0];
		expect(call[0].importerVersion).toBe(BOOK_FORMAT_IMPORTER_VERSION);
		expect(parseBookMarkup(call[6] ?? "", "body text")).toEqual(markup);
	});

	it("keeps the legacy version and no markup for a legacy import", async () => {
		vi.mocked(queries.addBookWithContent).mockClear();
		await commitBook(payload, {});
		const call = vi.mocked(queries.addBookWithContent).mock.calls[0];
		expect(call[0].importerVersion).toBe(IMPORTER_VERSION);
		expect(call[6]).toBeNull();
	});
});

const { reportEvent } = await import("../../telemetry");

describe("commitBook import report", () => {
	beforeEach(() => {
		vi.mocked(queries.addBookWithContent).mockClear();
		vi.mocked(reportEvent).mockClear();
	});

	it("stores the report and sends its counts, never a tag name", async () => {
		const report = {
			...emptyImportReport(),
			unknownElements: { "svg-caption": 2 },
			imagesScaled: 1,
		};
		await commitBook({ ...payload, importReport: report }, {});
		const call = vi.mocked(queries.addBookWithContent).mock.calls[0];
		expect(parseImportReport(call[7] ?? "")).toEqual(report);
		expect(reportEvent).toHaveBeenCalledTimes(1);
		const sent = JSON.stringify(vi.mocked(reportEvent).mock.calls[0]);
		expect(sent).not.toContain("svg-caption");
		expect(vi.mocked(reportEvent).mock.calls[0]).toEqual([
			"import_report",
			{
				extra: expect.objectContaining({ fileFormat: "epub", unknownElements: 2, imagesScaled: 1 }),
			},
		]);
	});

	it("sends nothing for a clean import and stores no report for a legacy one", async () => {
		await commitBook({ ...payload, importReport: emptyImportReport() }, {});
		expect(reportEvent).not.toHaveBeenCalled();
		await commitBook(payload, {});
		expect(vi.mocked(queries.addBookWithContent).mock.calls[1][7]).toBeNull();
	});
});

const { buildPageMapFor } = await import("../../page-maps");

describe("commitBook page links", () => {
	beforeEach(() => vi.mocked(buildPageMapFor).mockClear());

	it("C8: links a PDF's pages from their leads once the import is kept", async () => {
		const leads = ["Page one begins", "Page two begins"];
		const book = await commitBook(
			{ ...payload, fileFormat: "pdf", pageLeads: leads },
			{},
			undefined,
			{ awaitBackgroundWork: true },
		);
		expect(buildPageMapFor).toHaveBeenCalledWith(book.id, leads);
	});

	it("keeps the book when linking its pages fails", async () => {
		vi.mocked(buildPageMapFor).mockRejectedValueOnce(new Error("worker gone"));
		const book = await commitBook(
			{ ...payload, fileFormat: "pdf", pageLeads: ["Page one begins"] },
			{},
			undefined,
			{ awaitBackgroundWork: true },
		);
		expect(book.id).toBeTruthy();
	});

	it("links nothing for a book without pages", async () => {
		await commitBook(payload, {}, undefined, { awaitBackgroundWork: true });
		expect(buildPageMapFor).not.toHaveBeenCalled();
	});
});

describe("a page book whose file could not be kept", () => {
	const scan = {
		...payload,
		content: "",
		fileFormat: "pdf" as const,
		pageCount: 3,
		original: { bytes: new ArrayBuffer(8), extension: "pdf" },
	};

	// No originals store in this environment, so every keep fails.
	it("says so right after the insert, for a page book only", async () => {
		const lost = vi.fn();
		vi.mocked(queries.getBook).mockImplementationOnce(
			async (id: string) => ({ id, title: "Edited title" }) as never,
		);
		await commitBook(scan, {}, undefined, { awaitBackgroundWork: true, onPageFileNotKept: lost });
		expect(lost).toHaveBeenCalledExactlyOnceWith("Edited title");
		lost.mockClear();
		await commitBook({ ...payload, original: scan.original }, {}, undefined, {
			awaitBackgroundWork: true,
			onPageFileNotKept: lost,
		});
		expect(lost).not.toHaveBeenCalled();
	});

	it("stays quiet for a book deleted before the notice", async () => {
		const lost = vi.fn();
		vi.mocked(queries.getBook).mockImplementation(
			async (id: string) => ({ id, deleted: true }) as never,
		);
		try {
			await commitBook(scan, {}, undefined, { awaitBackgroundWork: true, onPageFileNotKept: lost });
		} finally {
			vi.mocked(queries.getBook).mockImplementation(async (id: string) => ({ id }) as never);
		}
		expect(lost).not.toHaveBeenCalled();
	});
});

describe("recordOriginal", () => {
	it("refreshes only where the file is kept, never the row a reader holds", async () => {
		queryClient.setQueryData(["books"], [{ id: "b1", filePath: null }]);
		queryClient.setQueryData(["books", "b1"], { id: "b1", filePath: null });
		queryClient.setQueryData(["books", "b1", "file-path"], null);
		await recordOriginal("b1", { filePath: "originals/x.pdf", sha256: "x", format: "pdf" }, "pdf");
		expect(queryClient.getQueryState(["books", "b1", "file-path"])?.isInvalidated).toBe(true);
		expect(queryClient.getQueryState(["books"])?.isInvalidated).toBe(false);
		expect(queryClient.getQueryState(["books", "b1"])?.isInvalidated).toBe(false);
	});
});

describe("the default place for new books (LESE-397.5)", () => {
	beforeEach(() => vi.mocked(placeNewImport).mockClear());
	const settle = () => new Promise((r) => setTimeout(r, 0));

	it("sends a book imported from a file on this device to its default place, after the background work", async () => {
		const book = await commitBook(payload, {}, undefined, { awaitBackgroundWork: true });
		await settle();
		expect(placeNewImport).toHaveBeenCalledWith(book.id);
	});

	it.each([
		["the user's own storage", { sourceConnectorId: "c1", sourcePath: "books/a.epub" }],
		["the catalog", { source: "gutenberg", catalogId: "g1" }],
		["the web", { source: "url", sourceUrl: "https://example.org/a" }],
	])("leaves a book from %s where its import put it", async (_from, extras) => {
		await commitBook(payload, extras, undefined, { awaitBackgroundWork: true });
		await settle();
		expect(placeNewImport).not.toHaveBeenCalled();
	});
});
