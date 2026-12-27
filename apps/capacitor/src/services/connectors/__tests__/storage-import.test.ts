import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pipeline = vi.hoisted(() => ({
	parsePickedFile: vi.fn(),
	parse: vi.fn(),
	commitStagedImport: vi.fn(),
	findCopyForImport: vi.fn(async (_: unknown) => null as { id: string } | null),
	findPageBookForImport: vi.fn(async (_: unknown) => null),
	attachImportToPageBook: vi.fn(),
	getBookIdsBySource: vi.fn(async (_: string) => new Map<string, string>()),
	adoptBookSource: vi.fn(async (_id: string, _c: string, _p: string) => {}),
	createCollectionWithBooks: vi.fn(async (_n: string, _ids: string[], _o: unknown) => ({
		id: "col-1",
	})),
	backend: vi.fn((): object | null => ({})),
	free: vi.fn((): number | null => null),
	native: vi.fn(() => false),
	desktop: vi.fn(() => false),
	appendBooksToCollection: vi.fn(async (_id: string, _ids: readonly string[]) => {}),
	getCollections: vi.fn(
		async (): Promise<
			{ id: string; name: string; ordered: boolean; seriesKey: string | null }[]
		> => [],
	),
}));

vi.mock("@capacitor/core", async (original) => {
	const real = await original<typeof import("@capacitor/core")>();
	return {
		...real,
		Capacitor: { ...real.Capacitor, isNativePlatform: () => pipeline.native() },
	};
});

vi.mock("../../../utils/platform", async (original) => {
	const real = await original<typeof import("../../../utils/platform")>();
	return {
		...real,
		get IS_DESKTOP() {
			return pipeline.desktop();
		},
	};
});

vi.mock("../../book-import", () => ({
	parsePickedFile: pipeline.parsePickedFile,
	commitStagedImport: pipeline.commitStagedImport,
}));
vi.mock("../../book-import/pipeline", () => ({ parse: pipeline.parse }));
vi.mock("../../book-import/page-book-link", () => ({
	findCopyForImport: pipeline.findCopyForImport,
	findPageBookForImport: pipeline.findPageBookForImport,
	attachImportToPageBook: pipeline.attachImportToPageBook,
}));
vi.mock("../../originals", () => ({ platformBackend: () => pipeline.backend() }));
vi.mock("../../originals/stream", async (original) => ({
	...(await original<typeof import("../../originals/stream")>()),
	freeBytes: async () => pipeline.free(),
}));
vi.mock("../../db/queries/books", () => ({
	getBookIdsBySource: pipeline.getBookIdsBySource,
	adoptBookSource: pipeline.adoptBookSource,
}));
vi.mock("../../db/queries/collections", () => ({
	createCollectionWithBooks: pipeline.createCollectionWithBooks,
	appendBooksToCollection: pipeline.appendBooksToCollection,
	getCollections: pipeline.getCollections,
	normalizeCollectionName: (name: string) => name.trim(),
	setCollectionDisplay: async () => {},
}));

import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { importErrorMessage } from "../../../pages/library/import-errors";
import { opdsSource, opdsSourcePath } from "../opds-source";
import { stopImports } from "../running-imports";
import { s3Source } from "../s3-source";
import { importCapOf, importRemoteFiles, listAllFiles, stageRemoteFile } from "../storage-import";
import type { StorageFile, StorageSource } from "../storage-source";
import { syncablePath } from "../storage-source";
import type { OpdsConfig, S3Config } from "../types";

const config: S3Config = {
	kind: "s3",
	endpoint: "https://acc.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "comics",
	prefix: "",
	pathStyle: false,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};

const komga: OpdsConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example/opds/v1.2/catalog",
	username: "jan",
	password: "hunter2-long",
	plainHttpConfirmed: false,
};

const file = (name: string, size: number | null = 1000): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size,
	sourcePath: name,
	href: name,
});

let commits = 0;
beforeEach(() => {
	commits = 0;
	for (const fn of Object.values(pipeline)) fn.mockClear();
	pipeline.parsePickedFile.mockImplementation(
		async (picked: { name: string; readWhole: () => Promise<unknown> }) => {
			await picked.readWhole();
			return { payload: { title: picked.name }, extras: {}, cleanup: vi.fn() };
		},
	);
	pipeline.commitStagedImport.mockImplementation(async () => ({ id: `book-${++commits}` }));
	pipeline.findCopyForImport.mockResolvedValue(null);
	pipeline.getBookIdsBySource.mockResolvedValue(new Map());
	pipeline.backend.mockReturnValue({});
	pipeline.free.mockReturnValue(null);
	pipeline.native.mockReturnValue(false);
	pipeline.desktop.mockReturnValue(false);
	pipeline.getCollections.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllGlobals());

/** A number is the file's bytes; `declared` is a Content-Length the body does not match. */
function stubBucket(files: Record<string, number | "fail" | { declared: number }>) {
	const fetch = vi.fn(async (url: string) => {
		const key = decodeURIComponent(new URL(url).pathname.slice(1));
		const entry = files[key];
		if (entry === undefined)
			return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
		if (entry === "fail") return Promise.reject(new TypeError(`Failed to fetch ${url}`));
		if (typeof entry === "object") {
			return new Response(new Uint8Array(10), {
				status: 200,
				headers: { "content-length": String(entry.declared) },
			});
		}
		return new Response(new Uint8Array(entry), {
			status: 200,
			headers: { "content-length": String(entry) },
		});
	});
	vi.stubGlobal("fetch", fetch);
	return fetch;
}

describe("importing one remote file", () => {
	it("checks the listed size against the limits before any byte is fetched", async () => {
		const fetch = stubBucket({});
		const source = s3Source("c1", config);
		await expect(
			stageRemoteFile(source, file("big.epub", TEXT_IMPORT_MAX_BYTES + 1)),
		).rejects.toThrow("FILE_TOO_LARGE");
		await expect(stageRemoteFile(source, file("big.pdf", PAGE_FILE_CAPS.pdf + 1))).rejects.toThrow(
			"PDF_TOO_LARGE",
		);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("takes off Android only what it may hold in memory", async () => {
		const fetch = stubBucket({});
		await expect(
			stageRemoteFile(s3Source("c1", config), file("big.pdf", TEXT_IMPORT_MAX_BYTES + 1)),
		).rejects.toThrow("REMOTE_TOO_LARGE_HERE");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("takes on the desktop what Android takes: PDFs and comics up to their page-file caps", async () => {
		pipeline.desktop.mockReturnValue(true);
		expect(importCapOf("a.pdf")).toBe(PAGE_FILE_CAPS.pdf);
		expect(importCapOf("a.cbz")).toBe(PAGE_FILE_CAPS.cbz);
		expect(importCapOf("a.cbr")).toBe(PAGE_FILE_CAPS.cbz);
		expect(importCapOf("a.epub")).toBe(TEXT_IMPORT_MAX_BYTES);
		const fetch = stubBucket({});
		// No store here, so a file under the cap stops at the store check, past the size check.
		pipeline.backend.mockReturnValue(null);
		const source = s3Source("c1", config);
		await expect(stageRemoteFile(source, file("at.pdf", PAGE_FILE_CAPS.pdf))).rejects.toThrow(
			"PAGE_FILES_UNSUPPORTED",
		);
		await expect(stageRemoteFile(source, file("over.pdf", PAGE_FILE_CAPS.pdf + 1))).rejects.toThrow(
			"PDF_TOO_LARGE",
		);
		await expect(stageRemoteFile(source, file("at.cbz", PAGE_FILE_CAPS.cbz))).rejects.toThrow(
			"PAGE_FILES_UNSUPPORTED",
		);
		await expect(stageRemoteFile(source, file("over.cbz", PAGE_FILE_CAPS.cbz + 1))).rejects.toThrow(
			"COMIC_TOO_LARGE",
		);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("keeps a browser tab at the text import limit", () => {
		expect(importCapOf("a.pdf")).toBe(TEXT_IMPORT_MAX_BYTES);
		expect(importCapOf("a.cbz")).toBe(TEXT_IMPORT_MAX_BYTES);
	});

	it("refuses a file it would store before downloading it when there is no store or no room", async () => {
		const fetch = stubBucket({});
		const pdf = file("big.pdf", TEXT_IMPORT_MAX_BYTES + 1);
		pipeline.native.mockReturnValue(true);
		pipeline.backend.mockReturnValue(null);
		await expect(stageRemoteFile(s3Source("c1", config), pdf)).rejects.toThrow(
			"PAGE_FILES_UNSUPPORTED",
		);
		pipeline.backend.mockReturnValue({});
		pipeline.free.mockReturnValue(1000);
		await expect(stageRemoteFile(s3Source("c1", config), pdf)).rejects.toThrow("STORAGE_FULL");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("stops reading once more arrives than the listing said is allowed", async () => {
		stubBucket({ "liar.epub": { declared: TEXT_IMPORT_MAX_BYTES + 10 } });
		await expect(stageRemoteFile(s3Source("c1", config), file("liar.epub", 10))).rejects.toThrow(
			"FILE_TOO_LARGE",
		);
		expect(pipeline.parsePickedFile).not.toHaveBeenCalled();
	});

	it("parses the download like a picked file and remembers where it came from", async () => {
		stubBucket({ "a.epub": 1000 });
		const progress: number[] = [];
		const staged = await stageRemoteFile(s3Source("c1", config), file("a.epub"), {
			onProgress: (p) => progress.push(p),
		});
		expect(staged.extras).toMatchObject({ sourceConnectorId: "c1", sourcePath: "a.epub" });
		expect(progress.at(-1)).toBe(50);
	});

	it("throws the download away once, also when the parse fails", async () => {
		const discard = vi.fn(async () => {});
		const source: StorageSource = {
			...s3Source("c1", config),
			download: async () => ({
				size: 10,
				contentType: null,
				nativePath: null,
				blob: new Blob([new Uint8Array(10)]),
				discard,
			}),
		};
		pipeline.parsePickedFile.mockRejectedValueOnce(new Error("EPUB_BROKEN"));
		await expect(stageRemoteFile(source, file("a.epub"))).rejects.toThrow("EPUB_BROKEN");
		expect(discard).toHaveBeenCalledTimes(1);
	});

	it("asks an OPDS server for the size the feed left out and fetches nothing over the limit", async () => {
		const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
			init?.method === "HEAD"
				? new Response(null, {
						status: 200,
						headers: { "content-length": String(TEXT_IMPORT_MAX_BYTES + 1) },
					})
				: new Response(new Uint8Array(10), { status: 200 }),
		);
		vi.stubGlobal("fetch", fetch);
		const href = "https://komga.example/opds/v1.2/books/1/file";
		await expect(
			stageRemoteFile(opdsSource("c1", komga), {
				...file("big.epub", null),
				href,
				sourcePath: opdsSourcePath("1", href, komga),
			}),
		).rejects.toThrow("FILE_TOO_LARGE");
		expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["HEAD"]);
	});

	it("refuses an entry that has no readable format", async () => {
		const source = s3Source("c1", config);
		await expect(
			stageRemoteFile(source, { ...file("x.mobi"), unavailable: "No format" }),
		).rejects.toThrow("FORMAT_UNSUPPORTED");
	});
});

describe("importing a folder", () => {
	it("imports in order into one collection; a failed file is named and the rest go on", async () => {
		stubBucket({ "1.cbz": 100, "2.cbz": "fail", "3.cbz": 100 });
		const result = await importRemoteFiles({
			mode: "download",
			source: s3Source("c1", config),
			files: [file("1.cbz"), file("2.cbz"), file("3.cbz")],
			collectionName: "Saga",
			describeError: importErrorMessage,
		});
		expect(result).toMatchObject({
			imported: 2,
			alreadyHad: 0,
			cancelled: false,
			collectionId: "col-1",
		});
		expect(result.failures).toEqual([
			{ file: file("2.cbz"), reason: "Couldn't reach your storage. Nothing was saved" },
		]);
		expect(pipeline.createCollectionWithBooks).toHaveBeenCalledWith("Saga", ["book-1", "book-2"], {
			ordered: true,
			series: false,
		});
	});

	it("does not import a catalog file again when its page stream changed (LESE-270.8)", async () => {
		const fetch = stubBucket({ "2.cbz": 100 });
		pipeline.getBookIdsBySource.mockResolvedValue(
			new Map([["2.cbz#e#pse=3.%2Fp%2F%7BpageNumber%7D", "had-2"]]),
		);
		const result = await importRemoteFiles({
			mode: "download",
			source: s3Source("c1", config),
			files: [{ ...file("2.cbz"), sourcePath: "2.cbz#e#pse=5.%2Fq%2F%7BpageNumber%7D" }],
			describeError: importErrorMessage,
		});
		expect(result).toMatchObject({ imported: 0, alreadyHad: 1, bookIds: ["had-2"] });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("does not import a file again: by its path without a download, by its bytes after one", async () => {
		const fetch = stubBucket({ "1.cbz": 100, "2.cbz": 100, "3.cbz": 100 });
		pipeline.getBookIdsBySource.mockResolvedValue(new Map([["2.cbz", "had-2"]]));
		pipeline.findCopyForImport.mockImplementation(async (staged: unknown) =>
			(staged as { payload: { title: string } }).payload.title === "3.cbz" ? { id: "had-3" } : null,
		);
		const result = await importRemoteFiles({
			source: s3Source("c1", config),
			files: [file("1.cbz"), file("2.cbz"), file("3.cbz")],
			collectionName: "Saga",
			mode: "download",
			describeError: importErrorMessage,
		});
		expect(result).toMatchObject({
			imported: 1,
			alreadyHad: 2,
			failures: [],
			bookIds: ["book-1", "had-2", "had-3"],
		});
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(pipeline.commitStagedImport).toHaveBeenCalledTimes(1);
		expect(pipeline.adoptBookSource).toHaveBeenCalledWith("had-3", "c1", "3.cbz");
		expect(pipeline.createCollectionWithBooks).toHaveBeenCalledWith(
			"Saga",
			["book-1", "had-2", "had-3"],
			{
				ordered: true,
				series: false,
			},
		);
	});

	it("fills the ordered collection a first import made instead of making a second", async () => {
		stubBucket({ "1.cbz": 100 });
		pipeline.createCollectionWithBooks.mockClear();
		pipeline.getCollections.mockResolvedValue([
			{ id: "plain", name: "Saga", ordered: false, seriesKey: null },
			{ id: "first", name: "Saga", ordered: true, seriesKey: null },
		]);
		const result = await importRemoteFiles({
			mode: "download",
			source: s3Source("c1", config),
			files: [file("1.cbz")],
			collectionName: "Saga",
			describeError: importErrorMessage,
		});
		expect(result.collectionId).toBe("first");
		expect(pipeline.appendBooksToCollection).toHaveBeenCalledWith("first", ["book-1"]);
		expect(pipeline.createCollectionWithBooks).not.toHaveBeenCalled();
	});

	it("adds every file, a known one too, to the end of the collection it was opened from (LESE-426)", async () => {
		stubBucket({ "1.cbz": 100 });
		pipeline.getBookIdsBySource.mockResolvedValue(new Map([["0.cbz", "had-0"]]));
		const result = await importRemoteFiles({
			mode: "stream",
			source: s3Source("c1", config),
			files: [file("0.cbz"), file("1.cbz")],
			intoCollectionId: "hickman",
			describeError: importErrorMessage,
		});
		expect(result).toMatchObject({ collectionId: "hickman", bookIds: ["had-0", "book-1"] });
		expect(pipeline.appendBooksToCollection).toHaveBeenCalledWith("hickman", ["had-0", "book-1"]);
		expect(pipeline.createCollectionWithBooks).not.toHaveBeenCalled();
		expect(pipeline.getCollections).not.toHaveBeenCalled();
	});

	it("names an entry it cannot import by its own reason", async () => {
		stubBucket({});
		const result = await importRemoteFiles({
			mode: "download",
			source: s3Source("c1", config),
			files: [{ ...file("x.mobi"), unavailable: "No format this app reads (MOBI)" }],
			describeError: importErrorMessage,
		});
		expect(result.failures[0].reason).toBe("No format this app reads (MOBI)");
		expect(result.collectionId).toBeNull();
	});

	it("stops on cancel without counting the file it broke off as failed or writing it", async () => {
		const controller = new AbortController();
		const source: StorageSource = {
			...s3Source("c1", config),
			download: async () => {
				controller.abort();
				throw new Error("CANCELLED");
			},
		};
		const result = await importRemoteFiles({
			source,
			files: [file("1.cbz"), file("2.cbz")],
			collectionName: "Saga",
			mode: "download",
			describeError: importErrorMessage,
			signal: controller.signal,
		});
		expect(result).toMatchObject({
			imported: 0,
			failures: [],
			cancelled: true,
			collectionId: null,
		});
		expect(pipeline.commitStagedImport).not.toHaveBeenCalled();
	});

	it("a stop (wipe, sign-out, removed connection) waits out the file in flight; nothing lands after it (LESE-406)", async () => {
		stubBucket({ "1.cbz": 100, "2.cbz": 100, "3.cbz": 100 });
		let releaseCommit = () => {};
		let committing = () => {};
		const inCommit = new Promise<void>((resolve) => {
			committing = resolve;
		});
		pipeline.commitStagedImport.mockImplementationOnce(async () => {
			committing();
			await new Promise<void>((resolve) => {
				releaseCommit = resolve;
			});
			return { id: `book-${++commits}` };
		});
		const run = importRemoteFiles({
			mode: "download",
			source: s3Source("c1", config),
			files: [file("1.cbz"), file("2.cbz"), file("3.cbz")],
			collectionName: "Saga",
			describeError: importErrorMessage,
		});
		await inCommit;
		let stopped = false;
		const stop = stopImports("c1").then(() => {
			stopped = true;
		});
		await Promise.resolve();
		expect(stopped).toBe(false);
		releaseCommit();
		await stop;
		const result = await run;
		expect(pipeline.commitStagedImport).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ cancelled: true, collectionId: null });
		expect(pipeline.createCollectionWithBooks).not.toHaveBeenCalled();
	});

	it("does not write a file whose parse a cancel broke into", async () => {
		stubBucket({ "1.cbz": 100, "2.cbz": 100 });
		const controller = new AbortController();
		const cleanup = vi.fn();
		pipeline.parsePickedFile.mockImplementationOnce(async () => {
			controller.abort();
			return { payload: { title: "1.cbz" }, extras: {}, cleanup };
		});
		const result = await importRemoteFiles({
			mode: "download",
			source: s3Source("c1", config),
			files: [file("1.cbz"), file("2.cbz")],
			collectionName: "Saga",
			describeError: importErrorMessage,
			signal: controller.signal,
		});
		expect(result).toMatchObject({ imported: 0, failures: [], cancelled: true });
		expect(pipeline.commitStagedImport).not.toHaveBeenCalled();
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it("imports an OPDS series in feed order, names a turned-down entry and skips known ones next time", async () => {
		const base = "https://komga.example/opds/v1.2/books";
		const fetch = vi.fn(async (url: string) =>
			url === `${base}/2/file`
				? new Response("", { status: 401 })
				: new Response(new Uint8Array(100), { status: 200, headers: { "content-length": "100" } }),
		);
		vi.stubGlobal("fetch", fetch);
		const entry = (id: string): StorageFile => {
			const href = `${base}/${id}/file`;
			return { ...file(`${id}.cbz`, 100), href, sourcePath: opdsSourcePath(id, href, komga) };
		};
		const series = [entry("1"), entry("2"), entry("3")];
		const source = opdsSource("c1", komga);
		const first = await importRemoteFiles({
			mode: "download",
			source,
			files: series,
			collectionName: "Saga",
			describeError: importErrorMessage,
		});
		expect(first).toMatchObject({ imported: 2, alreadyHad: 0, collectionId: "col-1" });
		expect(first.failures).toEqual([
			{ file: series[1], reason: importErrorMessage(new Error("SOURCE_LOGIN_REJECTED")) },
		]);
		expect(pipeline.commitStagedImport).toHaveBeenCalledTimes(2);
		expect(pipeline.createCollectionWithBooks).toHaveBeenCalledWith("Saga", ["book-1", "book-2"], {
			ordered: true,
			series: false,
		});

		fetch.mockClear();
		pipeline.getBookIdsBySource.mockResolvedValue(
			new Map([
				[series[0].sourcePath, "book-1"],
				[series[2].sourcePath, "book-2"],
			]),
		);
		const again = await importRemoteFiles({
			mode: "download",
			source,
			files: [series[0], series[2]],
			describeError: importErrorMessage,
		});
		expect(again).toMatchObject({ imported: 0, alreadyHad: 2, failures: [] });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("stops at a next link that points back and lists a file on two pages once", async () => {
		const pages: Record<string, { entries: StorageFile[]; cursor: string | null }> = {
			"": { entries: [file("1.cbz"), file("2.cbz")], cursor: "p2" },
			p2: { entries: [file("2.cbz"), file("3.cbz")], cursor: "p2" },
		};
		const list = vi.fn(async (_: string, cursor?: string | null) => ({
			title: "",
			...pages[cursor ?? ""],
		}));
		const source = { ...s3Source("c1", config), sortsByName: false, list };
		expect((await listAllFiles(source, "")).map((f) => f.name)).toEqual([
			"1.cbz",
			"2.cbz",
			"3.cbz",
		]);
		expect(list).toHaveBeenCalledTimes(2);
	});

	it("lists every page of a folder and puts a bucket's files in name order", async () => {
		const pages: Record<string, { entries: StorageFile[]; cursor: string | null }> = {
			"": { entries: [file("10.cbz"), file("2.cbz")], cursor: "p2" },
			p2: { entries: [file("1.cbz")], cursor: null },
		};
		const source = {
			...s3Source("c1", config),
			list: async (_: string, cursor?: string | null) => ({ title: "", ...pages[cursor ?? ""] }),
		};
		expect((await listAllFiles(source, "")).map((f) => f.name)).toEqual([
			"1.cbz",
			"2.cbz",
			"10.cbz",
		]);
		expect((await listAllFiles({ ...source, sortsByName: false }, "")).map((f) => f.name)).toEqual([
			"10.cbz",
			"2.cbz",
			"1.cbz",
		]);
	});
});

describe("the path a book remembers", () => {
	it("is left out when sync would refuse it, so one odd entry never fails a push", () => {
		expect(syncablePath("books/2/file#urn:uuid:1")).toBe("books/2/file#urn:uuid:1");
		expect(syncablePath("books/2#https://komga.example/id/2")).toBeNull();
		expect(syncablePath("x".repeat(5000))).toBeNull();
		expect(syncablePath("")).toBeNull();
	});
});
