// @vitest-environment node
/**
 * The backup drill: a library exported with `writeBackup` and restored into
 * other real SQLite libraries, fresh and already holding data.
 */
import type { SyncResponse } from "@lesefluss/core";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const source = createTestDb();
let current = source;
vi.mock("../../db/index", () => ({
	get db() {
		return current.db;
	},
}));
vi.mock("@capacitor/preferences", () => {
	const store = new Map<string, string>();
	return {
		Preferences: {
			get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
			set: async ({ key, value }: { key: string; value: string }) => {
				store.set(key, value);
			},
			remove: async ({ key }: { key: string }) => {
				store.delete(key);
			},
		},
	};
});
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
const accountTombstones = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
vi.mock("../../sync/index", async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchAccountTombstones: accountTombstones,
}));
const { Preferences } = await import("@capacitor/preferences");

const { addBookImages, addBookWithContent, getBookContent, getBookImageData } = await import(
	"../../db/queries/books"
);
const { queries } = await import("../../db/queries");
const { writeBackup } = await import("../write-backup");
const { BackupArchive, inThreadChannel } = await import("../archive-client");
const { openBackupFile, runRestore, getRestoreJob, resetRestore } = await import("../restore");
const { openBackup } = await import("../read-backup");
const { applySnapshot } = await import("../../sync/apply-snapshot");

const CONTENT = "# One\n\nFirst paragraph here.\n\nSecond paragraph here.";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const opened: ReturnType<typeof createTestDb>[] = [source];
afterAll(() => {
	for (const db of opened) db.close();
});

function book(id: string, over: Record<string, unknown> = {}) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "epub",
		size: Buffer.byteLength(CONTENT),
		isActive: false,
		addedAt: 1,
		updatedAt: 100,
		metadataUpdatedAt: 1,
		...over,
	};
}

async function seedSource() {
	await addBookWithContent(
		book("b1b1b1b1", { wordPosition: 4, lastRead: 500 }),
		CONTENT,
		null,
		[{ title: "One", startByte: 0 }],
		null,
		[{ key: "/i/map.png", alt: "map", startByte: 0 }],
	);
	await addBookImages("b1b1b1b1", [
		{
			key: "/i/map.png",
			mime: "image/png",
			dataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
			width: 2,
			height: 3,
			isLineArt: true,
		},
	]);
	await addBookWithContent(
		book("b2b2b2b2", { fileFormat: "txt" }),
		CONTENT,
		null,
		null,
		null,
		null,
	);
	source.raw.exec(`
		INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, note, created_at, updated_at)
			VALUES ('h1', 'b1b1b1b1', 1, 0, 2, 0, 'from backup', 1, 100);
		INSERT INTO glossary_entries (id, book_id, label, color, created_at, updated_at)
			VALUES ('g1', 'b1b1b1b1', 'Gregor', 'blue', 1, 1);
		INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, updated_at)
			VALUES ('r1', 'b1b1b1b1', 'scroll', 1, 2, 60000, 200, 0, 4, 2);
		INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('bm1', 'b1b1b1b1', 3, 1, 1);
	`);
	await queries.getSettings();
	source.raw.exec("UPDATE settings SET wpm = 520, updated_at = 1000");
}

async function exportBackup(manifest?: object): Promise<File> {
	const out: { file?: Blob } = {};
	const archive = new BackupArchive(inThreadChannel(), {
		format: "file",
		append: async () => {},
		close: async (file) => {
			out.file = file;
		},
	});
	await archive.open("b.zip", new Date());
	if (manifest) {
		await archive.add("manifest.json", { kind: "text", value: JSON.stringify(manifest) });
	} else {
		await writeBackup(archive, { appVersion: "9.9.9", now: new Date(Date.UTC(2026, 10, 19)) });
	}
	await archive.finish();
	if (!out.file) throw new Error("archive wrote no file");
	return new File([out.file], "lesefluss-backup-2026-11-19.zip");
}

function useLibrary() {
	const library = createTestDb();
	opened.push(library);
	current = library;
	return library;
}

async function restore(file: File) {
	resetRestore();
	await openBackupFile(file);
	const picked = getRestoreJob();
	await runRestore();
	const done = getRestoreJob();
	if (done.status !== "done") throw new Error(`restore ended ${JSON.stringify(done)}`);
	return { picked, summary: done.summary };
}

let backup: File;
beforeAll(async () => {
	await seedSource();
	backup = await exportBackup();
});

describe("restoring a backup", () => {
	it("brings a fresh library back with content, positions, highlights and sessions intact", async () => {
		useLibrary();
		const { picked, summary } = await restore(backup);
		expect(picked).toMatchObject({
			status: "picked",
			preview: {
				books: 2,
				newBooks: 2,
				highlights: 1,
				sessions: 1,
				exportedAt: Date.UTC(2026, 10, 19),
			},
		});
		expect(summary).toMatchObject({
			booksAdded: 2,
			highlightsAdded: 1,
			glossaryAdded: 1,
			sessionsAdded: 1,
			otherRestored: 1,
			settingsRestored: true,
			keptNewer: 0,
		});

		const b1 = await queries.getBook("b1b1b1b1");
		expect(b1).toMatchObject({
			wordPosition: 4,
			lastRead: 500,
			fileFormat: "epub",
			originKey: null,
		});
		const content = await getBookContent("b1b1b1b1");
		expect(content?.content).toBe(CONTENT);
		expect(content?.chapters).toBe('[{"title":"One","startWord":0}]');
		expect(JSON.parse(content?.imageAnchors ?? "null")).toEqual([
			{ word: 0, key: "/i/map.png", alt: "map" },
		]);
		expect(await getBookImageData("b1b1b1b1", "/i/map.png")).toBe(
			`data:image/png;base64,${PNG.toString("base64")}`,
		);
		expect(await queries.getAllHighlights()).toMatchObject([{ id: "h1", note: "from backup" }]);
		expect(await queries.getAllEntries()).toMatchObject([{ id: "g1" }]);
		expect(await queries.getAllReadingSessions()).toMatchObject([{ id: "r1", wordsRead: 200 }]);
		expect((await queries.getAllBookmarksForSync()).map((b) => b.id)).toEqual(["bm1"]);
		expect((await queries.getSettings()).wpm).toBe(520);
	});

	it("stamps adopted settings now, so the account's last-write-wins keeps them", async () => {
		useLibrary();
		const before = Date.now();
		await restore(backup);
		expect((await queries.getSettings()).updatedAt).toBeGreaterThanOrEqual(before);
	});

	it("resets both session watermarks when it adds or updates sessions, and only then", async () => {
		const library = useLibrary();
		const seed = async () => {
			await Preferences.set({ key: "sync_sessions_pushed_at", value: "5000" });
			await Preferences.set({ key: "sync_session_tombstones_at", value: "5000" });
		};
		const value = async (key: string) => (await Preferences.get({ key })).value;
		await seed();
		await restore(backup);
		expect(await value("sync_sessions_pushed_at")).toBeNull();
		expect(await value("sync_session_tombstones_at")).toBeNull();

		await seed();
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ sessionsAdded: 0, sessionsUpdated: 0 });
		expect(await value("sync_sessions_pushed_at")).toBe("5000");
		expect(await value("sync_session_tombstones_at")).toBe("5000");

		library.raw.prepare("UPDATE reading_sessions SET updated_at = 1").run();
		const updated = await restore(backup);
		expect(updated.summary).toMatchObject({ sessionsAdded: 0, sessionsUpdated: 1 });
		expect(await value("sync_sessions_pushed_at")).toBeNull();
	});

	it("leaves out what the account deleted since the backup was made", async () => {
		useLibrary();
		accountTombstones.mockResolvedValueOnce({
			bookIds: new Set(["b2b2b2b2"]),
			seriesIds: new Set(),
			sessionIds: new Set(["r1"]),
		});
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ booksAdded: 1, deletedHere: 1, sessionsAdded: 0 });
		expect((await queries.getBooksForSync()).map((b) => b.id)).toEqual(["b1b1b1b1"]);
		expect(await queries.getAllReadingSessions()).toEqual([]);
	});

	it("skips a book whose content is damaged and restores the rest", async () => {
		const zip = await JSZip.loadAsync(await backup.arrayBuffer());
		zip.file("books/b2b2b2b2/content.json", "{ not json");
		const damaged = new File(
			[(await zip.generateAsync({ type: "uint8array" })) as BlobPart],
			"d.zip",
		);
		useLibrary();
		const { summary } = await restore(damaged);
		expect(summary).toMatchObject({ booksAdded: 1, booksSkipped: 1, sessionsAdded: 1 });
		expect((await queries.getBooksForSync()).map((b) => b.id)).toEqual(["b1b1b1b1"]);
	});

	it("keeps this library's settings and counts a book deleted here instead of restoring it", async () => {
		useLibrary();
		await addBookWithContent(book("b1b1b1b1"), CONTENT, null, null, null, null);
		await queries.deleteBook("b1b1b1b1");
		await addBookWithContent(book("cccccccc"), CONTENT, null, null, null, null);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ booksAdded: 1, deletedHere: 1, settingsRestored: false });
		expect((await queries.getBook("b1b1b1b1"))?.deleted).toBe(true);
		expect((await queries.getSettings()).wpm).not.toBe(520);
	});

	it("keeps what this library holds newer", async () => {
		const library = useLibrary();
		await addBookWithContent(
			book("b1b1b1b1", { wordPosition: 6, updatedAt: 900 }),
			CONTENT,
			null,
			null,
			null,
			null,
		);
		library.raw.exec(`
			INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, note, created_at, updated_at)
				VALUES ('h1', 'b1b1b1b1', 1, 0, 2, 0, 'edited here', 1, 900);
		`);
		const { summary } = await restore(backup);
		expect((await queries.getBook("b1b1b1b1"))?.wordPosition).toBe(6);
		expect(await queries.getAllHighlights()).toMatchObject([{ id: "h1", note: "edited here" }]);
		expect(summary).toMatchObject({ booksAdded: 1, positionsUpdated: 0, highlightsUpdated: 0 });
		expect(summary.keptNewer).toBe(2);
	});

	it("updates what the backup holds newer", async () => {
		const library = useLibrary();
		await addBookWithContent(
			book("b1b1b1b1", { wordPosition: 1, updatedAt: 50 }),
			CONTENT,
			null,
			null,
			null,
			null,
		);
		library.raw.exec(`
			INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, note, created_at, updated_at)
				VALUES ('h1', 'b1b1b1b1', 1, 0, 2, 0, 'older', 1, 50);
		`);
		const { summary } = await restore(backup);
		expect((await queries.getBook("b1b1b1b1"))?.wordPosition).toBe(4);
		expect(await queries.getAllHighlights()).toMatchObject([{ id: "h1", note: "from backup" }]);
		expect(summary).toMatchObject({ positionsUpdated: 1, highlightsUpdated: 1 });
	});

	it("removes nothing that only this library holds", async () => {
		const library = useLibrary();
		await addBookWithContent(book("cccccccc"), CONTENT, null, null, null, null);
		library.raw.exec(`
			INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, note, created_at, updated_at)
				VALUES ('h9', 'cccccccc', 1, 0, 2, 0, 'mine', 1, 1);
			INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, updated_at)
				VALUES ('r9', 'cccccccc', 'scroll', 1, 2, 60000, 10, 0, 1, 2);
		`);
		await restore(backup);
		expect((await queries.getBooksForSync()).map((b) => b.id).sort()).toEqual([
			"b1b1b1b1",
			"b2b2b2b2",
			"cccccccc",
		]);
		expect((await queries.getAllHighlights()).map((h) => h.id).sort()).toEqual(["h1", "h9"]);
		expect((await queries.getAllReadingSessions()).map((s) => s.id).sort()).toEqual(["r1", "r9"]);
	});

	it("never applies a tombstone a backup carries", async () => {
		const library = useLibrary();
		await addBookWithContent(book("cccccccc"), CONTENT, null, null, null, null);
		library.raw.exec(`
			INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, note, created_at, updated_at)
				VALUES ('h9', 'cccccccc', 1, 0, 2, 0, 'mine', 1, 1);
			INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, updated_at)
				VALUES ('r9', 'cccccccc', 'scroll', 1, 2, 60000, 10, 0, 1, 2);
		`);
		const local = await queries.getBooksForSync();
		const tombstone = { ...local[0], bookId: "cccccccc", deleted: true, updatedAt: 9_999 };
		const data = {
			books: [tombstone],
			settings: null,
			highlights: [{ highlightId: "h9", bookId: "cccccccc", deleted: true, updatedAt: 9_999 }],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			deletedSessionIds: ["r9"],
			deletedSessionIdsAsOf: 9_999,
		} as unknown as SyncResponse;
		await applySnapshot(data, local, { source: "backup", addBook: async () => null });
		expect((await queries.getBooksForSync()).map((b) => b.id)).toEqual(["cccccccc"]);
		expect((await queries.getAllHighlights()).map((h) => h.id)).toEqual(["h9"]);
		expect((await queries.getAllReadingSessions()).map((s) => s.id)).toEqual(["r9"]);
	});

	it("refuses a backup from a newer app version, a file that is not a backup and a broken manifest", async () => {
		useLibrary();
		resetRestore();
		await openBackupFile(
			await exportBackup({ format: "lesefluss-backup", version: 2, exportedAt: Date.now() }),
		);
		expect(getRestoreJob()).toMatchObject({
			status: "failed",
			message: expect.stringMatching(/newer version/),
		});
		resetRestore();
		await openBackupFile(new File(["not a zip"], "notes.zip"));
		expect(getRestoreJob()).toMatchObject({
			status: "failed",
			message: "This file is not a Lesefluss backup.",
		});
		resetRestore();
		await openBackupFile(
			await exportBackup({ format: "lesefluss-backup", version: 1, exportedAt: 1e20 }),
		);
		expect(getRestoreJob()).toMatchObject({
			status: "failed",
			message: "This file is not a Lesefluss backup.",
		});
		expect(await queries.getBooksForSync()).toEqual([]);
	});

	it("leaves out rows and images that fail validation and restores the rest", async () => {
		const zip = await JSZip.loadAsync(await backup.arrayBuffer());
		const readJson = async (name: string) =>
			JSON.parse((await zip.file(name)?.async("string")) ?? "null");
		const sessions = await readJson("data/readingSessions.json");
		sessions.push({ ...sessions[0], sessionId: "r2", mode: "<script>", startedAt: 5, endedAt: 1 });
		zip.file("data/readingSessions.json", JSON.stringify(sessions));
		const record = await readJson("books/b1b1b1b1/content.json");
		record.images[0].mime = "text/html";
		zip.file("books/b1b1b1b1/content.json", JSON.stringify(record));
		const tampered = new File(
			[(await zip.generateAsync({ type: "uint8array" })) as BlobPart],
			"t.zip",
		);

		const opened = await openBackup(tampered);
		expect(opened.rejected).toBe(1);
		expect(opened.data.readingSessions.map((s) => s.sessionId)).toEqual(["r1"]);
		const content = await opened.readBookContent("b1b1b1b1");
		expect(content?.images).toEqual([]);
		expect(content?.content).toBe(CONTENT);

		useLibrary();
		const { summary } = await restore(tampered);
		expect(summary).toMatchObject({ booksAdded: 2, sessionsAdded: 1 });
		expect(await getBookImageData("b1b1b1b1", "/i/map.png")).toBeNull();
	});
});
