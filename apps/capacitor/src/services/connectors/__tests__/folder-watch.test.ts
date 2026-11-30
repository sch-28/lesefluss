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
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));

const state = vi.hoisted(() => ({
	connectedHere: true,
	listFails: false,
	duringList: null as null | (() => Promise<void>),
	files: [] as string[],
	/** How the import ends for a path: linked to a book with another path, a bad file, or the network. */
	outcomes: {} as Record<string, "copy" | string>,
	imported: [] as Array<{ paths: string[]; collectionName?: string; folderPath?: string | null }>,
}));

vi.mock("../connections", () => ({
	listConnections: async () => [{ id: "c1", label: "Shelf", connectedHere: state.connectedHere }],
}));

const fileOf = (path: string): StorageFile => ({
	kind: "file",
	key: path,
	name: path.split("/").pop() ?? path,
	size: 10,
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
} as unknown as StorageSource;

vi.mock("../storage-import", async (importOriginal) => ({
	...(await importOriginal<typeof import("../storage-import")>()),
	storageSourceFor: vi.fn(async () => source),
	importRemoteFiles: vi.fn(
		async (opts: { files: StorageFile[]; collectionName?: string; folderPath?: string | null }) => {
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
} = await import("../folder-watch");
const { intoOrderedCollection } = await import("../storage-import");
const { createCollectionWithBooks, getCollectionBookIds, getCollections } = await import(
	"../../db/queries/collections"
);
const { deleteBook, hardDeleteBook } = await import("../../db/queries/books");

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
	state.files = [];
	state.outcomes = {};
	state.imported = [];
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
		expect(summary).toEqual({ added: 0, failed: 0, unreachable: 1 });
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
