// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import type { BytesAnswer } from "../connector-http";
import type { ReadBytesOptions, StorageFile } from "../storage-source";

const MB = 1024 * 1024;

const state = vi.hoisted(() => ({
	file: new Uint8Array(0),
	whole: false,
	freeBytes: null as number | null,
	downloads: [] as Array<{ name: string; maxBytes: number }>,
	downloadedSize: null as number | null,
	discarded: 0,
}));

const source = vi.hoisted(() => ({
	kind: "s3" as const,
	fileAt: (sourcePath: string, name: string) => ({
		kind: "file",
		key: sourcePath,
		name,
		size: null,
		sourcePath,
		href: sourcePath,
	}),
	async readBytes(_href: string, { range }: ReadBytesOptions): Promise<BytesAnswer> {
		const size = state.file.byteLength;
		if (!range || state.whole)
			return {
				status: 200,
				contentRange: null,
				bytes: new Uint8Array(0),
				overflow: false,
				body: "",
			};
		const end = Math.min(range.offset + range.length, size) - 1;
		return {
			status: 206,
			contentRange: `bytes ${range.offset}-${end}/${size}`,
			bytes: state.file.slice(range.offset, end + 1),
			overflow: false,
			body: "",
		};
	},
	sizeOf: vi.fn(async () => state.file.byteLength),
	download: vi.fn(
		async (
			file: StorageFile,
			options: { maxBytes: number; onBytes?: (received: number) => void },
		) => {
			state.downloads.push({ name: file.name, maxBytes: options.maxBytes });
			options.onBytes?.(MB / 2);
			options.onBytes?.(MB);
			return {
				size: state.downloadedSize ?? state.file.byteLength,
				contentType: null,
				nativePath: "/cache/x",
				discard: async () => {
					state.discarded++;
				},
			};
		},
	),
}));

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
	registerPlugin: () => ({}),
}));
vi.mock("../storage-import", async (original) => ({
	...(await original<typeof import("../storage-import")>()),
	storageSourceFor: async () => source,
}));
const link = vi.hoisted(() => ({
	addFileToPageBook: vi.fn(
		async (_book: unknown, _file: unknown, options: { onProgress?: (pct: number) => void }) => {
			options.onProgress?.(100);
			return "attached";
		},
	),
}));
vi.mock("../../book-import/page-book-link", () => link);
const originals = vi.hoisted(() => ({
	platformBackend: () => ({}),
	releaseOriginal: vi.fn(async () => {}),
}));
vi.mock("../../originals", () => originals);
vi.mock("../../originals/stream", () => ({ freeBytes: async () => state.freeBytes }));
const db = vi.hoisted(() => ({
	getBook: vi.fn(),
	updateBook: vi.fn(async () => {}),
	setPageBookFingerprint: vi.fn(async () => {}),
}));
vi.mock("../../db/queries/books", async (original) => ({
	...(await original<typeof import("../../db/queries/books")>()),
	getBook: db.getBook,
	updateBook: db.updateBook,
}));
vi.mock("../../db/queries/page-books", async (original) => ({
	...(await original<typeof import("../../db/queries/page-books")>()),
	setPageBookFingerprint: db.setPageBookFingerprint,
}));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: async () => {} } }));

const {
	isStorageFileMissing,
	keepBookOffline,
	stopKeepingOffline,
	storagePlaceOf,
	storageReachOf,
	streamBlockOf,
	streamedBookFile,
} = await import("../streamed-book");

const pdf = (size: number) => {
	const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 13) % 251);
	bytes.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
	return bytes;
};

const book = makeBook({
	id: "atlas",
	positionUnit: "page",
	wordCount: 3_000,
	sourceConnectorId: "c1",
	sourcePath: "comics/atlas.pdf",
	sourceSha256: null,
	filePath: null,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	state.file = pdf(MB);
	state.whole = false;
	state.freeBytes = null;
	state.downloads = [];
	state.downloadedSize = null;
	state.discarded = 0;
	vi.clearAllMocks();
});

describe("where a book in the user's storage stands on this device", () => {
	it("is not known until the connections are, then here only when its own connection is set up here", () => {
		const here = [{ id: "c1", connectedHere: true }];
		expect(storageReachOf(book, undefined)).toBe("checking");
		expect(storageReachOf(book, here)).toBe("here");
		expect(storageReachOf(book, [{ id: "c1", connectedHere: false }])).toBe("not-here");
		expect(storageReachOf(book, [{ id: "c2", connectedHere: true }])).toBe("not-here");
		expect(storageReachOf({ ...book, sourcePath: null }, here)).toBe("none");
		expect(storageReachOf({ ...book, positionUnit: "word" }, here)).toBe("none");
		expect(storageReachOf({ ...book, deleted: true }, here)).toBe("none");
	});
});

const copy = makeBook({
	...book,
	id: "atlas-copy",
	isCopy: true,
	sourceConnectorId: null,
	sourcePath: null,
	copyConnectorId: "owen-c1",
	copyPath: "comics/atlas.pdf",
	copyOwnerId: "owen",
	copyConnectorLabel: "Owen's comics",
});
const shared = (over: Record<string, unknown> = {}) => ({
	id: "row-9",
	kind: "s3" as const,
	connectedHere: true,
	sharedBy: "owen",
	sharedByConnectorId: "owen-c1",
	...over,
});

describe("a copy's place in its owner's storage (LESE-368.7)", () => {
	it("streams from the connection its owner shared with her, under her own row's id", () => {
		expect(storageReachOf(copy, [shared()])).toBe("here");
		expect(storagePlaceOf(copy, [shared()])).toEqual({
			connectorId: "row-9",
			path: "comics/atlas.pdf",
		});
		expect(storageReachOf(copy, [shared({ connectedHere: false })])).toBe("not-here");
	});

	it("never binds by the bare connection id, nor to the same connection shared by someone else", () => {
		expect(storageReachOf(copy, [{ id: "owen-c1", kind: "s3", connectedHere: true }])).toBe(
			"needs-access",
		);
		expect(storageReachOf(copy, [shared({ sharedBy: "mallory" })])).toBe("needs-access");
		expect(storageReachOf(copy, [shared({ sharedByConnectorId: "owen-c2" })])).toBe("needs-access");
		expect(storagePlaceOf(copy, [{ id: "owen-c1", kind: "s3", connectedHere: true }])).toBeNull();
	});

	it("is no longer shared when the server withholds the place from a former member", () => {
		const withheld = {
			...copy,
			copyConnectorId: null,
			copyPath: null,
			copyOwnerId: null,
			copyPlaceWithheld: true,
		};
		expect(storageReachOf(withheld, [shared()])).toBe("no-longer-shared");
		expect(storageReachOf({ ...withheld, copyPlaceWithheld: false }, [shared()])).toBe("none");
	});

	it("reads nothing at a path that leaves the folder: the file is missing", () => {
		for (const copyPath of [
			"comics/../../secret.pdf",
			"%2e%2e/secret.pdf",
			"a\\b.pdf",
			"s3://x/y",
		]) {
			expect(storageReachOf({ ...copy, copyPath }, [shared()])).toBe("file-missing");
			expect(storagePlaceOf({ ...copy, copyPath }, [shared()])).toBeNull();
		}
	});

	it("an own book still binds by id, to any of her rows", () => {
		expect(storageReachOf(book, [{ id: "c1", connectedHere: true, sharedBy: "owen" }])).toBe(
			"here",
		);
	});

	it("streams the copy from its place, keyed by it", () => {
		const file = streamedBookFile(copy, { connectorId: "row-9", path: "comics/atlas.pdf" });
		expect(file.key).toBe("stream:row-9:comics/atlas.pdf");
	});
});

describe("whether a copy's file is at its place", () => {
	const place = { connectorId: "row-9", path: "comics/atlas.pdf" };

	it("is there when the storage gives its size", async () => {
		await expect(isStorageFileMissing(copy, place)).resolves.toBe(false);
	});

	it("is missing when the source refuses the path or the storage does not know it", async () => {
		const fileAt = source.fileAt;
		source.fileAt = (() => null) as unknown as typeof source.fileAt;
		await expect(isStorageFileMissing(copy, place)).resolves.toBe(true);
		source.fileAt = fileAt;
		for (const code of ["SOURCE_NOT_FOUND", "SOURCE_NO_PERMISSION", "SOURCE_REFUSED"]) {
			source.sizeOf.mockRejectedValueOnce(new Error(code));
			await expect(isStorageFileMissing(copy, place)).resolves.toBe(true);
		}
	});

	it("leaves any other failure to the read", async () => {
		source.sizeOf.mockRejectedValueOnce(new Error("SOURCE_OFFLINE"));
		await expect(isStorageFileMissing(copy, place)).resolves.toBe(false);
	});
});

describe("Keep offline", () => {
	it("downloads the whole file within its size and adds it to the book like a picked file", async () => {
		const progress: { received: number; total: number; copied: number | null }[] = [];
		await expect(
			keepBookOffline(book, { onProgress: (step) => progress.push(step) }),
		).resolves.toBe("attached");
		expect(progress).toEqual([
			{ received: MB / 2, total: MB, copied: null },
			{ received: MB, total: MB, copied: null },
			{ received: MB, total: MB, copied: 100 },
		]);
		expect(state.downloads).toEqual([{ name: "atlas.pdf", maxBytes: MB }]);
		expect(link.addFileToPageBook).toHaveBeenCalledWith(
			book,
			expect.objectContaining({ name: "atlas.pdf", size: MB }),
			expect.anything(),
		);
		expect(state.discarded).toBe(1);
	});

	it("refuses a file past the limits before downloading anything", async () => {
		state.file = pdf(64 * 1024);
		const claimed = source.readBytes;
		source.readBytes = async (href, options) => {
			const answer = await claimed(href, options);
			return {
				...answer,
				contentRange: (answer.contentRange ?? "").replace(/\/\d+$/, `/${900 * MB}`),
			};
		};
		try {
			await expect(keepBookOffline(book)).rejects.toThrow(/TOO_LARGE/);
			expect(source.download).not.toHaveBeenCalled();
		} finally {
			source.readBytes = claimed;
		}
	});

	it("refuses when the device has no room, before downloading", async () => {
		state.freeBytes = 10;
		await expect(keepBookOffline(book)).rejects.toThrow("STORAGE_FULL");
		expect(source.download).not.toHaveBeenCalled();
	});

	it("keeps nothing when fewer bytes came than the file has", async () => {
		state.downloadedSize = MB - 1;
		await expect(keepBookOffline(book)).rejects.toThrow("SOURCE_BAD_ANSWER");
		expect(link.addFileToPageBook).not.toHaveBeenCalled();
		expect(state.discarded).toBe(1);
	});

	it("still keeps a file from storage that only sends whole files", async () => {
		state.whole = true;
		await expect(keepBookOffline(book)).resolves.toBe("attached");
		expect(source.sizeOf).toHaveBeenCalled();
	});

	it("off forgets the file on this device only and frees it", async () => {
		db.getBook.mockResolvedValue({ ...book, filePath: "originals/atlas.pdf" });
		await stopKeepingOffline("atlas");
		expect(db.updateBook).toHaveBeenCalledWith(
			"atlas",
			{ filePath: null, originalSha256: null },
			undefined,
			{ isDeviceLocal: true },
		);
		expect(originals.releaseOriginal).toHaveBeenCalledWith("originals/atlas.pdf", "atlas");
	});

	it("off leaves a book that is not in the user's storage alone", async () => {
		db.getBook.mockResolvedValue({ ...book, sourceConnectorId: null, filePath: "originals/a.pdf" });
		await stopKeepingOffline("atlas");
		expect(db.updateBook).not.toHaveBeenCalled();
		expect(originals.releaseOriginal).not.toHaveBeenCalled();
	});

	it("off frees the copy of a book that left for Lesefluss cloud, once the caller saw it stored (D10)", async () => {
		db.getBook.mockResolvedValue({ ...book, sourceConnectorId: null, filePath: "originals/a.pdf" });
		await stopKeepingOffline("atlas", { heldByCloud: true });
		expect(db.updateBook).toHaveBeenCalledWith(
			"atlas",
			{ filePath: null, originalSha256: null },
			undefined,
			{ isDeviceLocal: true },
		);
		expect(originals.releaseOriginal).toHaveBeenCalledWith("originals/a.pdf", "atlas");
	});
});

describe("a book streamed from the user's storage", () => {
	it("sets the fingerprint once all of it was read and its pages were the book's", async () => {
		const file = streamedBookFile(book);
		expect(await file.format?.()).toBe("pdf");
		const bytes = await file.open();
		await bytes.read(0, MB);
		await settle();
		expect(db.setPageBookFingerprint).not.toHaveBeenCalled();
		file.matched?.();
		await settle();
		expect(db.setPageBookFingerprint).toHaveBeenCalledWith(
			"atlas",
			expect.stringMatching(/^[0-9a-f]{64}$/),
		);
	});

	it("sets no fingerprint when the file is not the format the book was", async () => {
		const file = streamedBookFile({ ...book, originalFormat: "cbz" });
		const bytes = await file.open();
		await bytes.read(0, MB);
		file.matched?.();
		await settle();
		expect(db.setPageBookFingerprint).not.toHaveBeenCalled();
	});

	it("never writes the book while only reading", async () => {
		const file = streamedBookFile(book);
		const bytes = await file.open();
		await bytes.read(1000, 10);
		await settle();
		expect(db.updateBook).not.toHaveBeenCalled();
		expect(db.setPageBookFingerprint).not.toHaveBeenCalled();
	});
});

describe("a comic the storage sends only whole (LESE-270.8)", () => {
	const comic = makeBook({ ...book, originalFormat: "cbz", sourcePath: "books/2#b2#pse=4.p" });
	const withPages = source as typeof source & { pageStream?: (path: string) => unknown };

	it("is read page by page when the catalog serves its pages, as the book's page count", async () => {
		state.whole = true;
		const pages = { count: 4, readPage: vi.fn() };
		withPages.pageStream = vi.fn(() => pages);
		try {
			const file = streamedBookFile(comic);
			expect(await file.format()).toBe("pse");
			expect(await file.openPageStream()).toEqual({ stream: pages, pageCount: 3 });
			expect(withPages.pageStream).toHaveBeenCalledWith("books/2#b2#pse=4.p");
			await expect(file.open()).rejects.toThrow("STREAM_KEEP_OFFLINE");
			file.matched?.();
			await settle();
			expect(db.setPageBookFingerprint).not.toHaveBeenCalled();
		} finally {
			withPages.pageStream = undefined;
		}
	});

	it("reads a file that streams by range as itself, even when the catalog serves its pages", async () => {
		state.whole = false;
		withPages.pageStream = vi.fn(() => ({ count: 4, readPage: vi.fn() }));
		try {
			expect(await streamedBookFile(comic).format()).not.toBe("pse");
			expect(withPages.pageStream).not.toHaveBeenCalled();
		} finally {
			withPages.pageStream = undefined;
		}
	});

	it("says Keep offline when the catalog serves no pages", async () => {
		state.whole = true;
		withPages.pageStream = vi.fn(() => null);
		try {
			await expect(streamedBookFile(comic).format()).rejects.toThrow("SOURCE_NO_RANGES");
		} finally {
			withPages.pageStream = undefined;
		}
		await expect(streamedBookFile(comic).format()).rejects.toThrow("SOURCE_NO_RANGES");
	});
});

describe("a catalog's file is named as the book was imported", () => {
	const fileAt = (sourcePath: string, name: string) => ({
		kind: "file" as const,
		key: sourcePath,
		name,
		size: null,
		sourcePath,
		href: sourcePath,
	});
	const catalog = { ...source, kind: "opds" as const, fileAt };

	it("so an EPUB without its mimetype first is not taken for a comic (ac-4)", async () => {
		const { storageFileOf } = await import("../streamed-book");
		const { sniffFormat } = await import("../remote-file");
		const epubBook = makeBook({ ...book, title: "Dune", originalFormat: "epub" });
		const file = storageFileOf(catalog as never, epubBook);
		expect(file.name).toBe("Dune.epub");
		const zipWithoutMimetype = new TextEncoder().encode("PK\x03\x04....META-INF/container.xml");
		expect(sniffFormat(zipWithoutMimetype, file.name)).toBe("epub");
		expect(sniffFormat(zipWithoutMimetype, "Dune")).toBe("cbz");
		const pulled = makeBook({ ...book, title: "Dune", originalFormat: null, fileFormat: "txt" });
		expect(storageFileOf(catalog as never, pulled).name).toBe("Dune");
	});
});

describe("whether a kept book can stream again (LESE-391)", () => {
	const withPages = source as typeof source & { pageStream?: (path: string) => unknown };

	it("streams a PDF within the cap", async () => {
		expect(await streamBlockOf(book)).toBeNull();
	});

	it("can't stream a CBR, a file past the cap or a storage that sends only whole files", async () => {
		const rar = new Uint8Array(MB);
		rar.set([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], 0);
		state.file = rar;
		expect(await streamBlockOf({ ...book, sourcePath: "comics/atlas.cbr" })).toBe("cbr");
		state.file = pdf(MB);
		const readBytes = source.readBytes;
		const head = pdf(64 * 1024);
		source.readBytes = async () => ({
			status: 206,
			contentRange: `bytes 0-${head.byteLength - 1}/${600 * MB}`,
			bytes: head,
			overflow: false,
			body: "",
		});
		try {
			expect(await streamBlockOf(book)).toBe("too-large");
		} finally {
			source.readBytes = readBytes;
		}
		state.whole = true;
		expect(await streamBlockOf(book)).toBe("no-ranges");
	});

	it("streams a comic the catalog serves page by page", async () => {
		state.whole = true;
		withPages.pageStream = vi.fn(() => ({ count: 4, readPage: vi.fn() }));
		try {
			expect(await streamBlockOf({ ...book, sourcePath: "books/2#b2#pse=4.p" })).toBeNull();
		} finally {
			withPages.pageStream = undefined;
		}
	});

	it("throws when the storage can't be asked", async () => {
		const readBytes = source.readBytes;
		source.readBytes = async () => {
			throw new Error("SOURCE_UNREACHABLE");
		};
		try {
			await expect(streamBlockOf(book)).rejects.toThrow("SOURCE_UNREACHABLE");
		} finally {
			source.readBytes = readBytes;
		}
	});
});
