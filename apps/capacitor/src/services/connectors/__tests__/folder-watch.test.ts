import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import type { StorageFile, StorageSource } from "../storage-source";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../query-client", () => ({
	queryClient: { invalidateQueries: vi.fn(), getQueryData: vi.fn() },
}));
vi.mock("../storage-fingerprint-queue", () => ({ prioritiseFingerprints: vi.fn(async () => {}) }));

const state = vi.hoisted(() => ({
	connectedHere: true,
	listFails: false,
	duringList: null as null | (() => Promise<void>),
	duringImport: null as null | (() => void),
	files: [] as string[],
	/** A path's bytes and pages in the bucket, where a test replaced it. */
	replaced: {} as Record<string, { size: number; pageCount: number | null }>,
	/** How the import ends for a path: linked to a book with another path, a bad file, or the network. */
	outcomes: {} as Record<string, "copy" | string>,
	imported: [] as Array<{ paths: string[]; collectionName?: string; folderPath?: string | null }>,
	modes: [] as string[],
	seriesJson: {} as Record<string, string>,
}));

vi.mock("../connections", () => ({
	listConnections: async () => [{ id: "c1", label: "Shelf", connectedHere: state.connectedHere }],
}));

const fileOf = (path: string): StorageFile => ({
	kind: "file",
	key: path,
	name: path.split("/").pop() ?? path,
	size: state.replaced[path]?.size ?? 10,
	sourcePath: path,
	href: path,
});

const source = {
	connectorId: "c1",
	kind: "s3",
	root: "",
	sortsByName: true,
	list: vi.fn(async () => {
		if (state.listFails) throw new Error("SOURCE_UNREACHABLE");
		await state.duringList?.();
		return { title: "", entries: state.files.map(fileOf), cursor: null };
	}),
	folderAt: (path: string) => path,
	folderPath: (location: string) => location || null,
	fileAt: (sourcePath: string, name: string) => ({ ...fileOf(sourcePath), name }),
	readBytes: vi.fn(async (href: string) => {
		const text = state.seriesJson[href];
		if (text === undefined) throw new Error("SOURCE_NOT_FOUND");
		const bytes = new TextEncoder().encode(text);
		return { status: 200, contentRange: null, bytes, overflow: false, body: "" };
	}),
} as unknown as StorageSource;

vi.mock("../storage-import", async (importOriginal) => ({
	...(await importOriginal<typeof import("../storage-import")>()),
	storageSourceFor: vi.fn(async () => source),
	stageStreamedFile: vi.fn(async (_source: StorageSource, file: StorageFile) => {
		const pageCount = state.replaced[file.sourcePath]?.pageCount;
		if (!pageCount) throw new Error("SOURCE_UNREACHABLE");
		return { payload: { pageCount, fileFormat: "cbz" }, extras: {} };
	}),
	importRemoteFiles: vi.fn(
		async (opts: {
			files: StorageFile[];
			collectionName?: string;
			folderPath?: string | null;
			mode: string;
			signal?: AbortSignal;
		}) => {
			state.duringImport?.();
			if (opts.signal?.aborted)
				return { imported: 0, alreadyHad: 0, failures: [], cancelled: true };
			state.modes.push(opts.mode);
			state.imported.push({
				paths: opts.files.map((f) => f.sourcePath),
				collectionName: opts.collectionName,
				folderPath: opts.folderPath,
			});
			const failures = [];
			let imported = 0;
			let alreadyHad = 0;
			for (const file of opts.files) {
				const outcome = state.outcomes[file.sourcePath];
				if (outcome === "copy") alreadyHad++;
				else if (outcome) failures.push({ file, reason: outcome });
				else {
					insertBook(`new:${file.sourcePath}`, file.sourcePath);
					imported++;
				}
			}
			return { imported, alreadyHad, failures, cancelled: false };
		},
	),
}));

const {
	checkWatchedFolders,
	checkWatchedFoldersOnOpen,
	unwatchFolder,
	watchFolder,
	watchStatusOf,
	manualWatchToast,
} = await import("../folder-watch");
const { stageStreamedFile, intoOrderedCollection } = await import("../storage-import");
const {
	createCollectionWithBooks,
	editCollection,
	getCollectionBookIds,
	getCollectionMembers,
	getCollections,
	getWatchedCollections,
	setCollectionDisplay,
	setCollectionWatched,
	setMembershipOrder,
} = await import("../../db/queries/collections");
const { deleteBook, hardDeleteBook } = await import("../../db/queries/books");
const { stopImports } = await import("../running-imports");
const { scheduleSyncPush } = await import("../../sync");

function insertBook(id: string, path: string, deleted = 0) {
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, is_active, added_at, deleted, source_connector_id, source_path)
			 VALUES (?, ?, 'epub', 1, 0, 0, 0, ?, 'c1', ?)`,
		)
		.run(id, id, deleted, path);
}

const FOLDER = { connectorId: "c1", path: "comics/part-7/" };

beforeEach(() => {
	raw.exec("DELETE FROM collection_entries");
	raw.exec("DELETE FROM collections");
	raw.exec("DELETE FROM books");
	raw.exec("DELETE FROM dropped_sources");
	state.connectedHere = true;
	state.listFails = false;
	state.duringList = null;
	state.duringImport = null;
	state.files = [];
	state.replaced = {};
	state.outcomes = {};
	state.imported = [];
	state.modes = [];
	state.seriesJson = {};
	vi.mocked(source.list).mockClear();
});

async function watch() {
	const id = await watchFolder(FOLDER, "part-7");
	await checkWatchedFolders(id);
	return id;
}

describe("watching a folder (LESE-270.6)", () => {
	it("makes a collection named after the folder and imports its new files into it", async () => {
		state.files = ["comics/part-7/1.cbz", "comics/part-7/2.cbz"];
		const id = await watchFolder(FOLDER, "part-7");
		await checkWatchedFolders(id);
		const [collection] = await getCollections();
		expect(collection).toMatchObject({
			id,
			name: "part-7",
			sourceConnectorId: "c1",
			sourcePath: "comics/part-7/",
			watched: true,
		});
		expect(state.imported[0]).toEqual({
			paths: ["comics/part-7/1.cbz", "comics/part-7/2.cbz"],
			collectionName: "part-7",
			folderPath: "comics/part-7/",
		});
	});

	it("finds the folder's collection by its source, not its name", async () => {
		const first = await watch();
		raw.prepare("UPDATE collections SET name = 'Renamed' WHERE id = ?").run(first);
		await unwatchFolder(first);
		const again = await watchFolder(FOLDER, "part-7");
		expect(again).toBe(first);
		expect(await getCollections()).toHaveLength(1);
		await checkWatchedFolders();
	});

	it("puts a watch's books into its own collection, renamed or not, never one of another folder", async () => {
		const id = await watch();
		raw.prepare("UPDATE collections SET name = 'Renamed' WHERE id = ?").run(id);
		const other = await createCollectionWithBooks("part-7", [], { ordered: true });
		insertBook("b1", "comics/part-7/1.cbz");
		expect(await intoOrderedCollection("part-7", ["b1"], FOLDER)).toBe(id);
		expect(await getCollectionBookIds(id)).toEqual(["b1"]);
		expect(await getCollectionBookIds(other.id)).toEqual([]);
	});

	it("makes the collection the import sheet asked for: a series, on a shelf (LESE-371)", async () => {
		insertBook("b1", "comics/part-7/1.cbz");
		const id = await intoOrderedCollection("part-7", ["b1"], FOLDER, {
			series: true,
			display: "shelf",
		});
		const [collection] = await getCollections();
		expect(collection.id).toBe(id);
		expect(collection.seriesKey).toBeTruthy();
		expect(collection.display).toBeNull();
		expect(await getCollectionBookIds(id)).toEqual(["b1"]);
	});

	it("joins a series of that name without moving its folder or its look", async () => {
		insertBook("b1", "comics/part-7/1.cbz");
		const id = await intoOrderedCollection("part-7", ["b1"], FOLDER, {
			series: true,
			display: "shelf",
		});
		insertBook("b2", "comics/other/2.cbz");
		const other = { connectorId: FOLDER.connectorId, path: "comics/other" };
		expect(await intoOrderedCollection("Part-7", ["b2"], other, { series: true })).toBe(id);
		const [collection] = await getCollections();
		expect(collection).toMatchObject({ id, display: null, sourcePath: FOLDER.path });
		expect(await getCollectionBookIds(id)).toEqual(["b1", "b2"]);
	});

	it("watching another folder into a series moves its watch there, off the old folder (LESE-391)", async () => {
		const id = await intoOrderedCollection("part-7", [], FOLDER, { series: true });
		await setCollectionWatched(id, true);
		const other = { connectorId: FOLDER.connectorId, path: "comics/other/" };
		expect(await watchFolder(other, "Part-7", { series: true })).toBe(id);
		const watched = await getWatchedCollections();
		expect(watched.map((c) => [c.id, c.sourcePath])).toEqual([[id, other.path]]);
		state.files = ["comics/other/1.cbz"];
		await checkWatchedFolders(id);
		expect(state.imported.map((run) => run.folderPath)).toEqual([other.path]);
	});

	it("shows a folder's collection as one card by default", async () => {
		const id = await intoOrderedCollection("part-7", [], FOLDER);
		const [collection] = await getCollections();
		expect(collection).toMatchObject({ id, display: "card", seriesKey: null });
	});

	describe("a new file of a name-ordered folder (LESE-362)", () => {
		const numbered = async (id: string) =>
			(await getCollectionMembers(id)).map((m) => [m.bookId, m.seriesIndex]);

		async function folderCollection() {
			for (const n of [1, 3, 10]) insertBook(`b${n}`, `comics/part-7/${n}.cbz`);
			return intoOrderedCollection("part-7", ["b1", "b3", "b10"], FOLDER, { byName: true });
		}

		it("takes its natural-sort place, the books after it moving down one", async () => {
			const id = await folderCollection();
			insertBook("b2", "comics/part-7/2.cbz");
			insertBook("b11", "comics/part-7/11.cbz");
			await intoOrderedCollection("part-7", ["b11", "b2"], FOLDER, { byName: true });
			expect(await numbered(id)).toEqual([
				["b1", 1],
				["b2", 2],
				["b3", 3],
				["b10", 4],
				["b11", 5],
			]);
		});

		it("goes at the end of a collection the reader reordered", async () => {
			const id = await folderCollection();
			await setMembershipOrder(id, [
				{ bookId: "b10", seriesIndex: 1, position: null },
				{ bookId: "b1", seriesIndex: 2, position: null },
				{ bookId: "b3", seriesIndex: 3, position: null },
			]);
			insertBook("b2", "comics/part-7/2.cbz");
			await intoOrderedCollection("part-7", ["b2"], FOLDER, { byName: true });
			expect(await numbered(id)).toEqual([
				["b10", 1],
				["b1", 2],
				["b3", 3],
				["b2", 4],
			]);
		});

		it("goes at the end when the source does not list by name", async () => {
			const id = await folderCollection();
			insertBook("b2", "comics/part-7/2.cbz");
			await intoOrderedCollection("part-7", ["b2"], FOLDER);
			expect((await numbered(id)).at(-1)).toEqual(["b2", 4]);
		});

		it("goes at the end of a collection that is no longer ordered", async () => {
			const id = await folderCollection();
			raw.prepare("UPDATE collections SET ordered = 0 WHERE id = ?").run(id);
			insertBook("b2", "comics/part-7/2.cbz");
			await intoOrderedCollection("part-7", ["b2"], FOLDER, { byName: true });
			expect(await numbered(id)).toEqual([
				["b1", 1],
				["b3", 2],
				["b10", 3],
				["b2", null],
			]);
		});
	});

	describe("how a watched folder's new files come in (LESE-362)", () => {
		const pageBook = (id: string, filePath: string | null) =>
			raw
				.prepare("UPDATE books SET position_unit = 'page', file_path = ? WHERE id = ?")
				.run(filePath, id);

		it("downloaded while all its page books are kept here, else streamed", async () => {
			insertBook("b1", "comics/part-7/1.cbz");
			insertBook("b2", "comics/part-7/2.cbz");
			pageBook("b1", "originals/b1.cbz");
			pageBook("b2", "originals/b2.cbz");
			const id = await watchFolder(FOLDER, "part-7");
			await intoOrderedCollection("part-7", ["b1", "b2"], FOLDER);
			state.files = ["comics/part-7/9.cbz"];
			await checkWatchedFolders(id);
			pageBook("b2", null);
			state.files = ["comics/part-7/10.cbz"];
			await checkWatchedFolders(id);
			expect(state.modes).toEqual(["download", "stream"]);
		});

		it("streamed in a folder with no page books yet", async () => {
			state.files = ["comics/part-7/1.cbz"];
			await watch();
			expect(state.modes).toEqual(["stream"]);
		});
	});

	it("makes a new folder collection one card in the library, and leaves a switched one alone (LESE-365)", async () => {
		insertBook("b1", "comics/part-7/1.cbz");
		const id = await intoOrderedCollection("part-7", ["b1"], FOLDER);
		const displayOf = async () => (await getCollections()).find((c) => c.id === id)?.display;
		expect(await displayOf()).toBe("card");
		await setCollectionDisplay(id, null);
		insertBook("b2", "comics/part-7/2.cbz");
		await intoOrderedCollection("part-7", ["b2"], FOLDER);
		expect(await displayOf()).toBeNull();
	});

	it("gives a collection an import made before folders were kept its folder, once", async () => {
		const older = await createCollectionWithBooks("part-7", [], { ordered: true });
		expect(await intoOrderedCollection("part-7", [], FOLDER)).toBe(older.id);
		expect(
			await intoOrderedCollection("part-7", [], { connectorId: "c1", path: "x/part-7/" }),
		).not.toBe(older.id);
		expect((await getCollections()).find((c) => c.id === older.id)).toMatchObject({
			sourcePath: "comics/part-7/",
		});
	});

	it("stamps a watch and an unwatch, so both reach the other devices", async () => {
		const id = await watchFolder(FOLDER, "part-7");
		await checkWatchedFolders();
		const stamp = () =>
			(
				raw.prepare("SELECT updated_at FROM collections WHERE id = ?").get(id) as {
					updated_at: number;
				}
			).updated_at;
		raw.prepare("UPDATE collections SET updated_at = 1 WHERE id = ?").run(id);
		await unwatchFolder(id);
		const afterUnwatch = stamp();
		expect(afterUnwatch).toBeGreaterThan(1);
		raw.prepare("UPDATE collections SET updated_at = 1 WHERE id = ?").run(id);
		await watchFolder(FOLDER, "part-7");
		await checkWatchedFolders();
		expect(stamp()).toBeGreaterThan(1);
	});

	it("looks once per app start", async () => {
		state.files = ["comics/part-7/1.cbz"];
		await watch();
		vi.mocked(source.list).mockClear();
		const done = vi.fn();
		checkWatchedFoldersOnOpen(done);
		checkWatchedFoldersOnOpen(done);
		await checkWatchedFolders();
		expect(done).toHaveBeenCalledTimes(1);
		expect(source.list).toHaveBeenCalledTimes(2);
	});

	it("never imports a file the library had from that path, deleted or forgotten", async () => {
		insertBook("kept", "comics/part-7/1.cbz");
		insertBook("deleted", "comics/part-7/2.cbz");
		await deleteBook("deleted");
		insertBook("gone", "comics/part-7/3.cbz");
		await hardDeleteBook("gone");
		state.files = [
			"comics/part-7/1.cbz",
			"comics/part-7/2.cbz",
			"comics/part-7/3.cbz",
			"comics/part-7/4.cbz",
		];
		await watch();
		expect(state.imported.flatMap((run) => run.paths)).toEqual(["comics/part-7/4.cbz"]);
	});

	it("knows a catalog file again when its page stream changed, was added or is gone (LESE-270.8)", async () => {
		insertBook("old", "books/1/file#book-1");
		insertBook("streamed", "books/2/file#book-2#pse=10.%2Fp%2F%7BpageNumber%7D");
		insertBook("deleted", "books/3/file#book-3#pse=4.%2Fp%2F%7BpageNumber%7D");
		await deleteBook("deleted");
		state.files = [
			"books/1/file#book-1#pse=8.%2Fp%2F%7BpageNumber%7D",
			"books/2/file#book-2#pse=12.%2Fq%2F%7BpageNumber%7D",
			"books/3/file#book-3",
			"books/4/file#book-4#pse=2.%2Fp%2F%7BpageNumber%7D",
		];
		await watch();
		expect(state.imported.flatMap((run) => run.paths)).toEqual([
			"books/4/file#book-4#pse=2.%2Fp%2F%7BpageNumber%7D",
		]);
	});

	it("downloads a file that is a copy of a book here, or can't be imported, only once; a network failure is tried again", async () => {
		state.files = [
			"comics/part-7/copy.cbz",
			"comics/part-7/bad.cbz",
			"comics/part-7/later.cbz",
			"comics/part-7/no-room.cbz",
			"comics/part-7/odd.cbz",
		];
		state.outcomes = {
			"comics/part-7/copy.cbz": "copy",
			"comics/part-7/bad.cbz": "COMIC_DAMAGED",
			"comics/part-7/later.cbz": "SOURCE_UNREACHABLE",
			"comics/part-7/no-room.cbz": "SQLITE_FULL",
			"comics/part-7/odd.cbz": "database is locked",
		};
		const id = await watch();
		state.imported = [];
		await checkWatchedFolders(id);
		expect(state.imported.map((run) => run.paths)).toEqual([
			["comics/part-7/later.cbz", "comics/part-7/no-room.cbz", "comics/part-7/odd.cbz"],
		]);
	});

	it("adds nothing when watching stops while the folder is being looked at", async () => {
		const id = await watch();
		state.files = ["comics/part-7/1.cbz"];
		state.duringList = () => unwatchFolder(id);
		await checkWatchedFolders(id);
		expect(state.imported).toEqual([]);
		expect(watchStatusOf(id)).toBeNull();
	});

	it("imports nothing when a wipe or sign-out stops the check while the folder is listed (LESE-406)", async () => {
		const id = await watch();
		state.files = ["comics/part-7/1.cbz"];
		state.duringList = async () => {
			void stopImports();
		};
		await checkWatchedFolders(id);
		expect(state.imported).toEqual([]);
		expect(watchStatusOf(id)).toBeNull();
	});

	it("a check stopped mid-import marks no file as seen, so the next check still brings them (LESE-406)", async () => {
		const id = await watch();
		state.files = ["comics/part-7/1.cbz", "comics/part-7/2.cbz"];
		state.duringImport = () => void stopImports();
		await checkWatchedFolders(id);
		expect(state.imported).toEqual([]);
		state.duringImport = null;
		await checkWatchedFolders(id);
		expect(state.imported.map((run) => run.paths)).toEqual([
			["comics/part-7/1.cbz", "comics/part-7/2.cbz"],
		]);
	});

	it("does nothing on a device without the connection, and says so", async () => {
		state.connectedHere = false;
		state.files = ["comics/part-7/1.cbz"];
		const id = await watch();
		expect(source.list).not.toHaveBeenCalled();
		expect(state.imported).toEqual([]);
		expect(watchStatusOf(id)).toEqual({ kind: "not-here" });
	});

	it("changes nothing when the folder can't be reached", async () => {
		insertBook("kept", "comics/part-7/1.cbz");
		state.listFails = true;
		const id = await watch();
		const summary = await checkWatchedFolders();
		expect(summary).toEqual({ added: 0, failed: 0, unreachable: 1, updated: 0 });
		expect(state.imported).toEqual([]);
		expect(watchStatusOf(id)).toMatchObject({ kind: "unreachable" });
		expect(raw.prepare("SELECT deleted FROM books WHERE id = 'kept'").get()).toEqual({
			deleted: 0,
		});
	});

	it("keeps the collection and its books when watching stops or a file disappears", async () => {
		state.files = ["comics/part-7/1.cbz"];
		insertBook("b1", "comics/part-7/1.cbz");
		const id = await watch();
		state.files = [];
		await checkWatchedFolders();
		await unwatchFolder(id);
		expect(await getCollections()).toMatchObject([
			{ id, watched: false, sourcePath: "comics/part-7/" },
		]);
		expect(raw.prepare("SELECT deleted FROM books WHERE id = 'b1'").get()).toEqual({ deleted: 0 });
		state.files = ["comics/part-7/2.cbz"];
		await checkWatchedFolders();
		expect(state.imported).toEqual([]);
	});
});

describe("Check folders, asked for by the reader (LESE-367)", () => {
	it("always answers: nothing new, files that failed, or what the check found", () => {
		expect(manualWatchToast({ added: 0, failed: 0, unreachable: 0, updated: 0 })).toEqual({
			kind: "info",
			message: "No new files in your watched folders",
		});
		expect(manualWatchToast({ added: 0, failed: 2, unreachable: 0, updated: 0 }).kind).toBe(
			"warning",
		);
		expect(manualWatchToast({ added: 3, failed: 0, unreachable: 0, updated: 0 })).toEqual({
			kind: "success",
			message: "Added 3 new books from watched folders",
		});
	});

	it("tells of updated books beside what else the check found (LESE-437)", () => {
		const updated = "1 book's file changed in your storage, and the book is updated";
		const told = (summary: Partial<Parameters<typeof manualWatchToast>[0]>) =>
			manualWatchToast({ added: 0, failed: 0, unreachable: 0, updated: 1, ...summary });
		expect(told({ added: 1 })).toEqual({
			kind: "success",
			message: `Added 1 new book from a watched folder. ${updated}.`,
		});
		expect(told({ failed: 1 })).toEqual({
			kind: "warning",
			message: `${updated}. A new file in a watched folder couldn't be added.`,
		});
		expect(told({ unreachable: 1 })).toEqual({
			kind: "warning",
			message: `${updated}. A watched folder couldn't be reached.`,
		});
		expect(told({ updated: 0, unreachable: 1 }).message).toBe(
			"A watched folder couldn't be reached. Nothing in it changed.",
		);
	});
});

describe("a series.json added to a watched folder (LESE-427)", () => {
	const SERIES = `${FOLDER.path}series.json`;
	const seriesJson = (text: string) =>
		JSON.stringify({ version: "1.0.2", metadata: { type: "comicSeries", description_text: text } });
	const descriptionOf = (id: string) =>
		(
			raw.prepare("SELECT description FROM collections WHERE id = ?").get(id) as {
				description: string | null;
			}
		).description;

	it("fills the empty description on the next check, with no new books", async () => {
		state.files = ["comics/part-7/1.cbz"];
		const id = await watch();
		expect(descriptionOf(id)).toBeNull();
		state.seriesJson[SERIES] = seriesJson("Part seven.");
		state.imported = [];
		vi.mocked(scheduleSyncPush).mockClear();
		await checkWatchedFolders(id);
		expect(state.imported).toEqual([]);
		expect(descriptionOf(id)).toBe("Part seven.");
		expect(scheduleSyncPush).toHaveBeenCalled();
	});

	it("keeps a description the reader set", async () => {
		state.files = ["comics/part-7/1.cbz"];
		const id = await watch();
		await editCollection(id, { description: "Mine." });
		state.seriesJson[SERIES] = seriesJson("Part seven.");
		await checkWatchedFolders(id);
		expect(descriptionOf(id)).toBe("Mine.");
	});

	it("checks the folder as before when the file is malformed", async () => {
		state.files = ["comics/part-7/1.cbz"];
		const id = await watch();
		state.seriesJson[SERIES] = "{ not json";
		state.files = ["comics/part-7/1.cbz", "comics/part-7/2.cbz"];
		await checkWatchedFolders(id);
		expect(state.imported.at(-1)?.paths).toEqual(["comics/part-7/2.cbz"]);
		expect(descriptionOf(id)).toBeNull();
		expect(watchStatusOf(id)).toEqual({ kind: "checked", added: 1, failed: 0 });
	});
});

describe("a file replaced in a watched folder (LESE-437)", () => {
	const PATH = "comics/part-7/1.cbz";
	const insertPageBook = (size: number | null) =>
		raw
			.prepare(
				`INSERT INTO books (id, title, file_format, position_unit, size, word_count, word_position, source_sha256, source_size, is_active, added_at, updated_at, deleted, source_connector_id, source_path)
				 VALUES ('p1', 'One', 'cbz', 'page', 1, 12000, 11300, 'old', ?, 0, 0, 5000, 0, 'c1', ?)`,
			)
			.run(size, PATH);
	const row = () =>
		raw
			.prepare(
				"SELECT word_count, word_position, updated_at, source_sha256, source_size FROM books WHERE id = 'p1'",
			)
			.get();
	const old = {
		word_count: 12000,
		word_position: 11300,
		updated_at: 5000,
		source_sha256: "old",
		source_size: 10,
	};

	beforeEach(() => {
		state.files = [PATH];
		vi.mocked(stageStreamedFile).mockClear();
	});

	it("gives the book the new file's pages without opening it, and tells", async () => {
		insertPageBook(10);
		const id = await watch();
		vi.mocked(scheduleSyncPush).mockClear();
		state.replaced[PATH] = { size: 8, pageCount: 8 };
		const summary = await checkWatchedFolders(id);
		expect(summary).toEqual({ added: 0, failed: 0, unreachable: 0, updated: 1 });
		expect(manualWatchToast(summary).message).toBe(
			"1 book's file changed in your storage, and the book is updated",
		);
		expect(row()).toEqual({
			word_count: 8000,
			word_position: 7000,
			updated_at: 5001,
			source_sha256: null,
			source_size: 8,
		});
		expect(scheduleSyncPush).toHaveBeenCalled();
		expect((await checkWatchedFolders(id)).updated).toBe(0);
		expect(stageStreamedFile).toHaveBeenCalledTimes(1);
	});

	it("counts the pages once of a book whose size it has no record of", async () => {
		insertPageBook(null);
		state.replaced[PATH] = { size: 10, pageCount: 12 };
		const id = await watch();
		expect((await checkWatchedFolders(id)).updated).toBe(0);
		expect(row()).toEqual(old);
		expect(stageStreamedFile).toHaveBeenCalledTimes(1);
	});

	it("finds a file that was replaced before any size was kept", async () => {
		insertPageBook(null);
		state.replaced[PATH] = { size: 8, pageCount: 8 };
		await watch();
		await checkWatchedFolders();
		expect(row()).toMatchObject({ word_count: 8000, word_position: 7000, source_size: 8 });
	});

	it("keeps the book as it is when the new file can't be read, and tries again", async () => {
		insertPageBook(10);
		const id = await watch();
		state.replaced[PATH] = { size: 8, pageCount: null };
		expect((await checkWatchedFolders(id)).updated).toBe(0);
		expect(row()).toEqual(old);
		state.replaced[PATH] = { size: 8, pageCount: 8 };
		expect((await checkWatchedFolders(id)).updated).toBe(1);
	});
});
