import { COMIC_MAX_INFLATED_BYTES } from "@lesefluss/book-import/comic/archive";
import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { buildCbz, comicInfoXml, pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { buildPdf } from "@lesefluss/book-import/test-fixtures/build-pdf";
import { TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import type { StagedImport } from "../../book-import/types";
import type { BytesAnswer } from "../connector-http";
import type { ReadBytesOptions, StorageFile, StorageSource } from "../storage-source";
import { PART7_LISTING } from "./part7-listing";

const MB = 1024 * 1024;

const state = vi.hoisted(() => ({
	files: {} as Record<string, Uint8Array>,
	whole: false,
	/** Bytes the storage sent, per file. */
	served: {} as Record<string, number>,
	committed: [] as StagedImport[],
	downloaded: [] as string[],
	/** The folder's collection already here, and its books by path. */
	existing: null as { id: string; ordered: boolean; sourcePath: string } | null,
	members: [] as { bookId: string; seriesIndex: number | null; position: number }[],
	byPath: new Map<string, string>(),
	seriesJson: null as Uint8Array | null,
	description: null as string | null,
}));

const source = vi.hoisted(() => ({
	connectorId: "c1",
	kind: "s3" as const,
	root: "",
	sortsByName: true,
	async readBytes(href: string, { range }: ReadBytesOptions): Promise<BytesAnswer> {
		if (href === "series.json") {
			if (!state.seriesJson) throw new Error("SOURCE_NOT_FOUND");
			return {
				status: 200,
				contentRange: null,
				bytes: state.seriesJson,
				overflow: false,
				body: "",
			};
		}
		const bytes = state.files[href];
		if (!range || state.whole)
			return {
				status: 200,
				contentRange: null,
				bytes: new Uint8Array(0),
				overflow: false,
				body: "",
			};
		const end = Math.min(range.offset + range.length, bytes.byteLength) - 1;
		state.served[href] = (state.served[href] ?? 0) + end + 1 - range.offset;
		return {
			status: 206,
			contentRange: `bytes ${range.offset}-${end}/${bytes.byteLength}`,
			bytes: bytes.slice(range.offset, end + 1),
			overflow: false,
			body: "",
		};
	},
	sizeOf: async (file: { href: string }) => state.files[file.href].byteLength,
	download: async (file: { href: string }) => {
		state.downloaded.push(file.href);
		return {
			size: 1,
			contentType: null,
			nativePath: null,
			blob: new Blob(),
			discard: async () => {},
		};
	},
	fileAt: (sourcePath: string, name: string) => ({
		kind: "file",
		key: sourcePath,
		name,
		size: null,
		sourcePath,
		href: name,
	}),
	folderPath: (location: string) => location,
	folderAt: (path: string) => path,
}));

vi.mock("../storage-import", async (original) => ({
	...(await original<typeof import("../storage-import")>()),
	storageSourceFor: async () => source,
}));
vi.mock("../../book-import", () => ({
	parsePickedFile: vi.fn(async (picked: { name: string }) => ({
		payload: { title: picked.name, content: "", fileFormat: "cbz" },
		extras: {},
	})),
	commitStagedImport: vi.fn(async (staged: StagedImport) => {
		state.committed.push(staged);
		const id = `book-${state.committed.length}`;
		state.byPath.set(staged.extras.sourcePath ?? "", id);
		return { id };
	}),
}));
vi.mock("../../book-import/commit", () => ({ commitBook: vi.fn() }));
vi.mock("../../book-import/page-book-link", () => ({
	findCopyForImport: async () => null,
	findPageBookForImport: async () => null,
	attachImportToPageBook: vi.fn(),
}));
vi.mock("../../originals", () => ({ platformBackend: () => ({}) }));
vi.mock("../../originals/stream", () => ({ freeBytes: async () => null }));
vi.mock("../../db/queries/books", async (original) => ({
	...(await original<typeof import("../../db/queries/books")>()),
	getBookIdsBySource: async () => new Map(state.byPath),
	adoptBookSource: vi.fn(),
}));
vi.mock("../../db/queries/collection-entries", async (original) => ({
	...(await original<typeof import("../../db/queries/collection-entries")>()),
	getCollectionEntries: async () => [],
}));
vi.mock("../../db/queries/collections", async (original) => ({
	...(await original<typeof import("../../db/queries/collections")>()),
	createCollectionWithBooks: async () => ({ id: "col-1" }),
	setCollectionFolder: async () => {},
	getCollectionByFolder: async () => state.existing,
	getCollectionMembers: async () => state.members,
	setMembershipOrder: vi.fn(),
	addBooksToCollection: vi.fn(),
	appendBooksToCollection: vi.fn(),
	setCollectionDisplay: async () => {},
	getCollections: async () => [],
	normalizeCollectionName: (name: string) => name.trim(),
	collectionLacksDescription: async () => !state.description,
	fillEmptyCollectionDescription: async (_id: string, description: string) => {
		state.description ??= description;
	},
}));
const fingerprint = vi.hoisted(() => vi.fn(async (_id: string, _sha: string) => {}));
vi.mock("../../db/queries/page-books", async (original) => ({
	...(await original<typeof import("../../db/queries/page-books")>()),
	setPageBookFingerprint: fingerprint,
}));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: async () => {} } }));

const { coverPreviewOf, importRemoteFiles, stageStorageFile } = await import("../storage-import");
const { clearStagedCache } = await import("../staged-cache");
const collections = await import("../../db/queries/collections");
const { streamedBookFile } = await import("../streamed-book");
const { buildImportedBookRow } = await vi.importActual<typeof import("../../book-import/commit")>(
	"../../book-import/commit",
);

// pdf.js runs in the test's own thread: there are no Workers here.
vi.mock("../../book-import/pdfjs", () => ({
	loadPdfjs: () => import("pdfjs-dist/legacy/build/pdf.mjs"),
	pdfWorkerFactory: async () => () => {
		throw new Error("no workers in tests");
	},
}));
const parsing = vi.hoisted(() => ({ fail: null as string | null }));
vi.mock("../../book-import/pipeline", async (original) => {
	const actual = await original<typeof import("../../book-import/pipeline")>();
	return {
		...actual,
		parse: vi.fn(async (...args: Parameters<typeof actual.parse>) => {
			if (parsing.fail) throw new Error(parsing.fail);
			return actual.parse(...args);
		}),
	};
});
const { parse } = await import("../../book-import/pipeline");

const PAGES = 24;
const PAGE_BYTES = MB;

/** A comic of `PAGES` stored pages of a megabyte each, its ComicInfo first. */
async function comic(title: string, moreInfo = ""): Promise<Uint8Array> {
	const page = (n: number) => {
		const data = new Uint8Array(PAGE_BYTES);
		data.set(pngHeader(800, 1200));
		data[100] = n;
		return { name: `p${String(n).padStart(3, "0")}.png`, data };
	};
	return new Uint8Array(
		await buildCbz({
			entries: [
				{ name: "ComicInfo.xml", data: comicInfoXml(`<Title>${title}</Title>${moreInfo}`) },
				...Array.from({ length: PAGES }, (_, i) => page(i + 1)),
			],
		}),
	);
}

const fileOf = (name: string, size: number | null = null): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size,
	sourcePath: `comics/${name}`,
	href: name,
});

beforeEach(async () => {
	state.files = {};
	state.whole = false;
	state.served = {};
	state.committed = [];
	state.downloaded = [];
	parsing.fail = null;
	state.existing = null;
	state.members = [];
	state.byPath = new Map();
	state.seriesJson = null;
	state.description = null;
	vi.mocked(collections.addBooksToCollection).mockClear();
	vi.mocked(collections.setMembershipOrder).mockClear();
	vi.mocked(collections.appendBooksToCollection).mockClear();
	fingerprint.mockClear();
	vi.mocked(parse).mockClear();
	clearStagedCache();
});

describe("a folder imported by streaming (LESE-362)", () => {
	it("reads only ranges of each file and commits every book with its title and pages, no file kept", async () => {
		state.files["1.cbz"] = await comic("One");
		state.files["2.cbz"] = await comic("Two");
		const result = await importRemoteFiles({
			source: source as unknown as StorageSource,
			files: [fileOf("1.cbz"), fileOf("2.cbz")],
			collectionName: "Saga",
			folderPath: "comics/",
			mode: "stream",
			describeError: String,
		});
		expect(result).toMatchObject({ imported: 2, failures: [], collectionId: "col-1" });
		expect(state.downloaded).toEqual([]);
		for (const name of ["1.cbz", "2.cbz"]) {
			const size = state.files[name].byteLength;
			// The probe, the directory and ComicInfo: a small part of the file.
			expect(state.served[name]).toBeLessThan(3 * PAGE_BYTES);
			expect(state.served[name]).toBeLessThan(size / 8);
		}
		expect(state.committed.map((s) => s.payload.title)).toEqual(["One", "Two"]);
		for (const staged of state.committed) {
			expect(staged.payload.pageCount).toBe(PAGES);
			expect(staged.payload.original).toBeNull();
			expect(staged.stored).toBeUndefined();
		}
		expect(state.committed[0].extras).toMatchObject({
			sourceConnectorId: "c1",
			sourcePath: "comics/1.cbz",
		});
	});

	it("fills the collection's description from the folder's series.json, and only an empty one (LESE-427)", async () => {
		state.files["1.cbz"] = await comic("One");
		state.seriesJson = new TextEncoder().encode(
			JSON.stringify({ metadata: { name: "Saga", description_text: "<p>A space opera.</p>" } }),
		);
		const importSaga = () =>
			importRemoteFiles({
				source: source as unknown as StorageSource,
				files: [fileOf("1.cbz")],
				collectionName: "Saga",
				folderPath: "comics/",
				mode: "stream",
				describeError: String,
			});
		expect(await importSaga()).toMatchObject({ imported: 1, collectionId: "col-1" });
		expect(state.description).toBe("A space opera.");
		expect(state.committed.map((c) => c.extras.sourcePath)).toEqual(["comics/1.cbz"]);

		state.description = "Mine.";
		state.byPath = new Map();
		await importSaga();
		expect(state.description).toBe("Mine.");
	});

	it("imports a folder without a series.json as before (LESE-427)", async () => {
		state.files["1.cbz"] = await comic("One");
		const result = await importRemoteFiles({
			source: source as unknown as StorageSource,
			files: [fileOf("1.cbz")],
			collectionName: "Saga",
			folderPath: "comics/",
			mode: "stream",
			describeError: String,
		});
		expect(result).toMatchObject({ imported: 1, failures: [], collectionId: "col-1" });
		expect(state.description).toBeNull();
	});

	it("fills a comic's description from its ComicInfo Summary with the same ranges (LESE-427)", async () => {
		state.files["1.cbz"] = await comic(
			"One",
			"<Summary>Collects &lt;i&gt;Thor&lt;/i&gt; #1-4</Summary>",
		);
		await importRemoteFiles({
			source: source as unknown as StorageSource,
			files: [fileOf("1.cbz")],
			mode: "stream",
			describeError: String,
		});
		expect(state.downloaded).toEqual([]);
		expect(state.served["1.cbz"]).toBeLessThan(3 * PAGE_BYTES);
		const [staged] = state.committed;
		const row = buildImportedBookRow(staged.payload, staged.extras, undefined, {
			id: "b1",
			addedAt: 1,
			size: 0,
		});
		expect(row.description).toBe("Collects Thor #1-4");
	});

	it("puts a new file of the folder at its place by name in the folder's collection", async () => {
		state.files["2.cbz"] = await comic("Two");
		state.existing = { id: "col-1", ordered: true, sourcePath: "comics/" };
		state.byPath = new Map([
			["comics/1.cbz", "one"],
			["comics/3.cbz", "three"],
		]);
		state.members = [
			{ bookId: "one", seriesIndex: 1, position: 0 },
			{ bookId: "three", seriesIndex: 2, position: 1 },
		];
		await importRemoteFiles({
			source: source as unknown as StorageSource,
			files: [fileOf("2.cbz")],
			collectionName: "Saga",
			folderPath: "comics/",
			mode: "stream",
			describeError: String,
		});
		expect(collections.setMembershipOrder).toHaveBeenCalledWith("col-1", [
			{ bookId: "three", seriesIndex: 3, position: 1 },
		]);
		expect(vi.mocked(collections.addBooksToCollection).mock.calls[0][3]?.get("book-1")).toBe(2);
		expect(collections.appendBooksToCollection).not.toHaveBeenCalled();
	});

	it("is not held to a browser tab's download limit, since nothing is kept", async () => {
		state.files["big.cbz"] = await comic("Big");
		const staged = await stageStorageFile(
			source as unknown as StorageSource,
			fileOf("big.cbz", TEXT_IMPORT_MAX_BYTES * 3),
			"stream",
		);
		expect(staged.payload.pageCount).toBe(PAGES);
		expect(state.downloaded).toEqual([]);
	});

	it("imports a comic whose pages together unpack past the import cap, since none is unpacked (LESE-366)", async () => {
		const each = ZIP_LIMITS.entryBytes;
		const count = Math.floor(COMIC_MAX_INFLATED_BYTES / each) + 1;
		state.files["huge.cbz"] = new Uint8Array(
			await buildCbz({
				entries: Array.from({ length: count }, (_, i) => ({
					name: `${i}.png`,
					data: pngHeader(800, 1200),
					deflate: true,
					declaredSize: each,
					declaredCompressedSize: each,
				})),
			}),
		);
		const staged = await stageStorageFile(
			source as unknown as StorageSource,
			fileOf("huge.cbz"),
			"stream",
		);
		expect(staged.payload).toMatchObject({ pageCount: count, original: null });
		expect(state.downloaded).toEqual([]);
	});

	it("downloads as before when Download is chosen, from a storage without ranges, and a CBR", async () => {
		state.files["1.cbz"] = await comic("One");
		state.files["2.cbr"] = new Uint8Array(10);
		const s = source as unknown as StorageSource;
		await stageStorageFile(s, fileOf("1.cbz"), "download");
		expect(state.served).toEqual({});
		await stageStorageFile(s, fileOf("2.cbr"), "stream");
		expect(state.served).toEqual({});
		state.whole = true;
		await stageStorageFile(s, fileOf("1.cbz"), "stream");
		expect(state.downloaded).toEqual(["1.cbz", "2.cbr", "1.cbz"]);
	});

	it("reads a scanned PDF as a page book by ranges, and downloads one with text", async () => {
		state.files["scan.pdf"] = new Uint8Array(
			buildPdf({ title: "Scan", pages: Array.from({ length: 30 }, () => []) }),
		);
		const s = source as unknown as StorageSource;
		const staged = await stageStorageFile(s, fileOf("scan.pdf"), "stream");
		expect(staged.payload).toMatchObject({ title: "Scan", pageCount: 30, original: null });
		expect(vi.mocked(parse).mock.calls[0][3]).toEqual({ pageBookOnly: true, streamed: true });
		expect(state.downloaded).toEqual([]);
		parsing.fail = "PDF_HAS_TEXT";
		clearStagedCache();
		await stageStorageFile(s, fileOf("scan.pdf"), "stream");
		expect(state.downloaded).toEqual(["scan.pdf"]);
	});

	it("downloads a file the book could not find again by its path", async () => {
		state.files["1.cbz"] = await comic("One");
		const s = source as unknown as StorageSource;
		await stageStorageFile(s, { ...fileOf("1.cbz"), sourcePath: "" }, "stream");
		expect(state.served).toEqual({});
		expect(state.downloaded).toEqual(["1.cbz"]);
	});

	it("opens the committed book by streaming it, and its fingerprint lands once all of it was read", async () => {
		state.files["1.cbz"] = await comic("One");
		await importRemoteFiles({
			source: source as unknown as StorageSource,
			files: [fileOf("1.cbz")],
			mode: "stream",
			describeError: String,
		});
		const [staged] = state.committed;
		const row = buildImportedBookRow(staged.payload, staged.extras, undefined, {
			id: "one",
			addedAt: 1,
			size: 0,
		});
		expect(row).toMatchObject({ filePath: null, positionUnit: "page", sourcePath: "comics/1.cbz" });
		expect(row.sourceSha256).toBeUndefined();
		const book = makeBook({ ...row, sourceSha256: null, filePath: null });
		const file = streamedBookFile(book);
		expect(await file.format()).toBe("cbz");
		const bytes = await file.open();
		const page = await bytes.read(5 * PAGE_BYTES, 1000);
		expect(page.byteLength).toBe(1000);
		await bytes.read(0, bytes.size);
		file.matched?.();
		await vi.waitFor(() =>
			expect(fingerprint).toHaveBeenCalledWith("one", expect.stringMatching(/^[0-9a-f]{64}$/)),
		);
	});
});

describe("cover previews in the storage browser (LESE-363)", () => {
	const s = source as unknown as StorageSource;

	it("reads a comic's cover by a few ranges, a small part of the file", async () => {
		state.files["1.cbz"] = await comic("One");
		await coverPreviewOf(s, fileOf("1.cbz"));
		expect(state.served["1.cbz"]).toBeLessThan(3 * PAGE_BYTES);
		expect(state.served["1.cbz"]).toBeLessThan(state.files["1.cbz"].byteLength / 8);
	});

	it("lets the import reuse what the preview read, with no second read of the file", async () => {
		state.files["1.cbz"] = await comic("One");
		await coverPreviewOf(s, fileOf("1.cbz"));
		const previewBytes = state.served["1.cbz"];
		const result = await importRemoteFiles({
			source: s,
			files: [fileOf("1.cbz")],
			collectionName: undefined,
			folderPath: null,
			mode: "stream",
			describeError: String,
		});
		expect(result).toMatchObject({ imported: 1, failures: [] });
		expect(state.served["1.cbz"]).toBe(previewBytes);
		expect(parse).toHaveBeenCalledTimes(1);
		expect(state.committed[0].payload).toMatchObject({ title: "One", pageCount: PAGES });
	});

	it("reads a file again once it changed size in the storage", async () => {
		state.files["1.cbz"] = await comic("One");
		await coverPreviewOf(s, fileOf("1.cbz", 1));
		await stageStorageFile(s, fileOf("1.cbz", 2), "stream");
		expect(parse).toHaveBeenCalledTimes(2);
	});

	it("has no preview for a CBR, an EPUB or an unavailable file, and reads nothing for them", async () => {
		for (const name of ["1.cbr", "1.epub"])
			expect(await coverPreviewOf(s, fileOf(name))).toBeNull();
		expect(await coverPreviewOf(s, { ...fileOf("1.cbz"), unavailable: "Too big" })).toBeNull();
		expect(state.served).toEqual({});
	});

	it("is null for a PDF with text and fails for a broken file, which the row shows by its icon", async () => {
		state.files["scan.pdf"] = new Uint8Array(buildPdf({ title: "Scan", pages: [[]] }));
		parsing.fail = "PDF_HAS_TEXT";
		expect(await coverPreviewOf(s, fileOf("scan.pdf"))).toBeNull();
		parsing.fail = "BROKEN_ARCHIVE";
		await expect(coverPreviewOf(s, fileOf("scan.pdf"))).rejects.toThrow("BROKEN_ARCHIVE");
	});
});

describe("a folder import of files whose covers were never read (LESE-402)", () => {
	const s = source as unknown as StorageSource;
	const listed = PART7_LISTING.map(([name, mb]) => ({
		...fileOf(name, mb * MB),
		sourcePath: `marvel/part-7/${name}`,
	}));

	beforeEach(async () => {
		const body = new Uint8Array(
			await buildCbz({
				entries: [1, 2].map((n) => ({ name: `p${n}.png`, data: pngHeader(800, 1200) })),
			}),
		);
		for (const file of listed) state.files[file.href] = body;
	});

	it("imports all 110, in order, when only the first 24 rows had their covers read", async () => {
		for (const file of listed.slice(0, 24)) await coverPreviewOf(s, file);
		const result = await importRemoteFiles({
			source: s,
			files: listed,
			collectionName: "part-7",
			folderPath: "marvel/part-7/",
			mode: "stream",
			describeError: String,
		});
		expect(result).toMatchObject({ imported: 110, failures: [], cancelled: false });
		expect(state.committed.map((c) => c.extras.sourcePath)).toEqual(
			listed.map((f) => f.sourcePath),
		);
	});

	it("names a file it could not import, and a run broken off is imported to the end by the next", async () => {
		const broken = listed[40];
		state.files[broken.href] = new Uint8Array(4096);
		const stop = new AbortController();
		const first = await importRemoteFiles({
			source: s,
			files: listed,
			collectionName: "part-7",
			folderPath: "marvel/part-7/",
			mode: "stream",
			describeError: (err) => (err instanceof Error ? err.message : String(err)),
			signal: stop.signal,
			onProgress: ({ done }) => {
				if (done === 30) stop.abort();
			},
		});
		expect(first).toMatchObject({ imported: 30, failures: [], cancelled: true });
		const second = await importRemoteFiles({
			source: s,
			files: listed,
			collectionName: "part-7",
			folderPath: "marvel/part-7/",
			mode: "stream",
			describeError: (err) => (err instanceof Error ? err.message : String(err)),
		});
		expect(second).toMatchObject({ imported: 79, alreadyHad: 30, cancelled: false });
		expect(second.failures).toEqual([{ file: broken, reason: expect.stringMatching(/^[A-Z_]+$/) }]);
		expect(state.committed.map((c) => c.extras.sourcePath)).toEqual(
			listed.filter((f) => f !== broken).map((f) => f.sourcePath),
		);
	});
});
