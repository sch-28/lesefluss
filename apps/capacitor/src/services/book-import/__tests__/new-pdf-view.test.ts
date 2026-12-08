import type { BookPayload } from "@lesefluss/book-import";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: {} }));
const settings = vi.hoisted(() => ({ defaultReaderMode: "standard" }));
vi.mock("../../db/queries", () => ({
	queries: {
		addBookWithContent: vi.fn(async () => {}),
		getBook: vi.fn(async (id: string) => ({ id })),
		updateBook: vi.fn(async () => {}),
		hasLiveCollectionEntries: vi.fn(async () => false),
		getSettings: vi.fn(async () => settings),
	},
}));
const keep = vi.hoisted(() => ({ fails: false }));
vi.mock("../../originals", () => ({
	platformBackend: () => ({}),
	keepOriginal: vi.fn(async () => {
		if (keep.fails) throw new Error("disk full");
		return { filePath: "originals/x.pdf", sha256: "abc", done: () => {} };
	}),
	keepClaimedOriginal: vi.fn(),
	releaseOriginal: vi.fn(async () => {}),
	sha256OfBytes: vi.fn(async () => "abc"),
}));
vi.mock("../../series-collections", () => ({
	applyImportSeriesChoice: vi.fn(async () => {}),
	scheduleCollectionReconcile: vi.fn(async () => {}),
}));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));
vi.mock("../store-images", () => ({ storeBookImages: vi.fn(async () => 0) }));
vi.mock("../../page-maps", () => ({ buildPageMapFor: vi.fn(async () => null) }));
vi.mock("../../social/collection-shares", () => ({ scheduleSharedCopyLinks: vi.fn() }));

const { commitBook } = await import("../commit");
const { readerViewOf } = await import("../../reader-view");

const pdf: BookPayload = {
	content: "Page one begins here.",
	title: "Printed",
	author: null,
	fileFormat: "pdf",
	original: { bytes: new ArrayBuffer(8), extension: "pdf" },
};

const importBook = (payload: BookPayload) =>
	commitBook(payload, {}, undefined, { awaitBackgroundWork: true });

afterEach(() => {
	localStorage.clear();
	settings.defaultReaderMode = "standard";
	keep.fails = false;
});

describe("the view a newly imported book opens in", () => {
	it("is the original pages for a text PDF whose file was kept", async () => {
		const book = await importBook(pdf);
		expect(readerViewOf(book.id)).toBe("pages");
	});

	it("stays text when the reader starts in RSVP, which only the text has", async () => {
		settings.defaultReaderMode = "rsvp";
		const book = await importBook(pdf);
		expect(readerViewOf(book.id)).toBe("text");
	});

	it("stays text when the file could not be kept, and for any other format", async () => {
		keep.fails = true;
		const lost = await importBook(pdf);
		expect(readerViewOf(lost.id)).toBe("text");
		keep.fails = false;
		const epub = await importBook({
			...pdf,
			fileFormat: "epub",
			original: { bytes: new ArrayBuffer(8), extension: "epub" },
		});
		expect(readerViewOf(epub.id)).toBe("text");
	});
});
