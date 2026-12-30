// @vitest-environment node
/**
 * The backup drill: a library exported with `writeBackup` and restored into
 * other real SQLite libraries, fresh and already holding data.
 */
import { createHash } from "node:crypto";
import { Capacitor } from "@capacitor/core";
import { buildPdf } from "@lesefluss/book-import/test-fixtures/build-pdf";
import { revisionContentHash, type SyncResponse, WordIndex } from "@lesefluss/core";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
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
const saveOriginalFile = vi.hoisted(() =>
	vi.fn(async (id: string, _original: { bytes: ArrayBuffer; extension: string }) => `books/${id}`),
);
const saveClaimedOriginal = vi.hoisted(() =>
	vi.fn(
		async (
			id: string,
			original: {
				sha256: string;
				extension: string;
				chunks: () => AsyncIterable<Uint8Array>;
			},
			_fileFormat?: string,
		): Promise<string | null> => {
			const bytes: number[] = [];
			for await (const chunk of original.chunks()) bytes.push(...chunk);
			claimedBytes.push(bytes);
			return `books/${id}`;
		},
	),
);
const claimedBytes = vi.hoisted((): number[][] => []);
vi.mock("../../book-import/commit", () => ({ saveOriginalFile, saveClaimedOriginal }));
const pickFiles = vi.hoisted(() => vi.fn());
vi.mock("@capawesome/capacitor-file-picker", () => ({ FilePicker: { pickFiles } }));
const { Preferences } = await import("@capacitor/preferences");

const {
	addBookImages,
	addBookWithContent,
	getBookContent,
	getBookImageData,
	getBookImages,
	getBookWordIndexJson,
} = await import("../../db/queries/books");
const { queries } = await import("../../db/queries");
const { writeBackup } = await import("../write-backup");
const { BackupArchive, inThreadChannel } = await import("../archive-client");
const { openBackupFile, pickBackupFile, runRestore, getRestoreJob, resetRestore } = await import(
	"../restore"
);
const { openBackup } = await import("../read-backup");
const { applySnapshot } = await import("../../sync/apply-snapshot");

const CONTENT = "# One\n\nFirst paragraph here.\n\nSecond paragraph here.";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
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

const AMBIENCE_MIX = '{"master":0.7,"layers":{"rain":0.6,"whales":0.2}}';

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
		INSERT INTO page_marks (id, book_id, page, kind, color, width, geom, text, deleted, created_at, updated_at)
			VALUES ('aaaaaaaaaaaaaaa1', 'b1b1b1b1', 0, 'pen', 'yellow', 'medium', '{"pts":[1,2,3,4]}', NULL, 0, 1, 50);
	`);
	await queries.getSettings();
	source.raw.exec(
		`UPDATE settings SET wpm = 520, ambience_mix = '${AMBIENCE_MIX}', ambience_on = 1, updated_at = 1000`,
	);
}

async function exportBackup(
	manifest?: object,
	openOriginal?: (
		path: string,
	) => Promise<{ size: number; read: (o: number, l: number) => Promise<Uint8Array> }>,
): Promise<File> {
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
		await writeBackup(archive, {
			appVersion: "9.9.9",
			now: new Date(Date.UTC(2026, 10, 19)),
			openOriginal,
		});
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

function tombstones(over: Record<string, Set<string>> = {}) {
	return {
		bookIds: new Set(),
		seriesIds: new Set(),
		sessionIds: new Set(),
		highlightIds: new Set(),
		glossaryIds: new Set(),
		liveBookIds: new Set(),
		...over,
	};
}

/** Sets the compressed size the central directory states for `name`. */
function patchCompressedSize(zip: Uint8Array, name: string, size: number) {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const target = new TextEncoder().encode(name);
	for (let at = 0; at + 46 <= zip.length; at++) {
		if (view.getUint32(at, true) !== 0x02014b50) continue;
		const at46 = at + 46;
		if (
			view.getUint16(at + 28, true) === target.length &&
			target.every((c, i) => zip[at46 + i] === c)
		) {
			view.setUint32(at + 20, size, true);
			return;
		}
	}
	throw new Error(`no entry ${name}`);
}

/** The backup with some of its files rewritten; `edit` gets and sets parsed JSON. */
async function tamper(
	file: File,
	// biome-ignore lint/suspicious/noExplicitAny: tests rewrite backup JSON of any shape
	edit: (zip: JSZip, json: (name: string) => Promise<any>) => Promise<void>,
): Promise<File> {
	const zip = await JSZip.loadAsync(await file.arrayBuffer());
	await edit(zip, async (name) => JSON.parse((await zip.file(name)?.async("string")) ?? "null"));
	return new File([(await zip.generateAsync({ type: "uint8array" })) as BlobPart], "t.zip");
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
		expect(await queries.getSettings()).toMatchObject({
			wpm: 520,
			ambienceMix: AMBIENCE_MIX,
			ambienceOn: false,
		});
	});

	it("restores the other settings when the backup's ambience mix is unreadable", async () => {
		useLibrary();
		const file = await tamper(backup, async (zip, json) => {
			const settings = await json("data/settings.json");
			settings.synced.ambienceMix = "garbage";
			zip.file("data/settings.json", JSON.stringify(settings));
		});
		await restore(file);
		expect(await queries.getSettings()).toMatchObject({ wpm: 520, ambienceMix: null });
	});

	it("brings saved mixes back", async () => {
		useLibrary();
		const mix = '{"master":0.5,"layers":{"rain":0.5}}';
		const id = "00000000-0000-4000-8000-0000000000aa";
		const file = await tamper(backup, async (zip) => {
			const row = { mixId: id, name: "Night", mix, deleted: false, createdAt: 1, updatedAt: 2 };
			zip.file("data/savedMixes.json", JSON.stringify([row]));
		});
		await restore(file);
		expect(await queries.getAllSavedMixesForSync()).toMatchObject([{ id, name: "Night", mix }]);
	});

	it("brings custom themes back, so a restored light or dark pick still finds its theme", async () => {
		useLibrary();
		const id = "custom:00000000-0000-4000-8000-0000000000aa";
		const file = await tamper(backup, async (zip) => {
			zip.file(
				"data/customThemes.json",
				JSON.stringify([
					{
						themeId: id,
						name: "Dusk",
						mode: "dark",
						colors: {
							background: "#101418",
							foreground: "#e6e1d8",
							surface: "#1a2026",
							accent: "#7fb0d8",
						},
						deleted: false,
						createdAt: 1,
						updatedAt: 2,
					},
				]),
			);
		});
		await restore(file);
		expect(await queries.getAllCustomThemesForSync()).toMatchObject([
			{ id, name: "Dusk", mode: "dark" },
		]);
	});

	it("brings a collection's watched folder back (LESE-270.6)", async () => {
		const from = useLibrary();
		from.raw.exec(
			"INSERT INTO collections (id, name, sort_order, source_connector_id, source_path, watched, created_at, updated_at) VALUES ('c2', 'Comics', 1, 'c0ffee01', 'comics/', 1, 1, 1)",
		);
		from.raw.exec(
			"INSERT INTO connectors (id, kind, label, display_host, plain_http, created_at, updated_at) VALUES ('c0ffee01', 's3', 'My bucket', 's3.example.com', 0, 1, 1)",
		);
		const file = await exportBackup();
		useLibrary();
		await restore(file);
		expect(await queries.getAllCollectionsForSync()).toMatchObject([
			{ id: "c2", sourceConnectorId: "c0ffee01", sourcePath: "comics/", watched: true },
		]);
		// The connection comes back to be set up again; its keys never were in the backup.
		expect(await queries.getConnectors()).toMatchObject([{ id: "c0ffee01", label: "My bucket" }]);
	});

	it("brings a page book back as pages, its count and place intact", async () => {
		useLibrary();
		await addBookWithContent(
			book("a0a0a0a0", {
				fileFormat: "pdf",
				positionUnit: "page",
				wordCount: 300_000,
				wordPosition: 41_000,
			}),
			"",
		);
		const file = await exportBackup();
		useLibrary();
		await restore(file);
		expect(await queries.getBook("a0a0a0a0")).toMatchObject({
			positionUnit: "page",
			wordCount: 300_000,
			wordPosition: 41_000,
		});
	});

	it("brings a finished page book back finished, on its last page", async () => {
		useLibrary();
		await addBookWithContent(
			book("a0a0a0a1", {
				fileFormat: "pdf",
				positionUnit: "page",
				wordCount: 300_000,
				wordPosition: 299_500,
				finishedAt: 1_234,
			}),
			"",
		);
		const file = await exportBackup();
		useLibrary();
		await restore(file);
		expect(await queries.getBook("a0a0a0a1")).toMatchObject({
			positionUnit: "page",
			wordPosition: 299_500,
			finishedAt: 1_234,
		});
	});

	it("restores a page book that sync would refuse, keeping its fingerprint and options", async () => {
		useLibrary();
		await addBookWithContent(
			book("a1a1a1a1", {
				fileFormat: "pdf",
				positionUnit: "page",
				wordCount: 0,
				wordPosition: 0,
				sourceSha256: "c".repeat(64),
				pageOptions: '{"direction":"rtl","coverAlone":false}',
				pageOptionsUpdatedAt: 700,
			}),
			"",
		);
		const file = await exportBackup();
		useLibrary();
		await restore(file);
		expect(await queries.getBook("a1a1a1a1")).toMatchObject({
			positionUnit: "page",
			wordCount: 0,
			sourceSha256: "c".repeat(64),
			pageOptions: '{"direction":"rtl","coverAlone":false}',
			pageOptionsUpdatedAt: 700,
		});
	});

	it("backs up a scanned PDF with its file and restores it at its page with its options, a lost file named and left missing (LESE-264.7 ac-1, ac-3)", async () => {
		const pdf = new Uint8Array(buildPdf({ title: "One Piece 01", pages: [[], [], [], []] }));
		const pdfSha = sha(pdf);
		const pageBook = {
			fileFormat: "pdf",
			positionUnit: "page",
			wordCount: 4_000,
			wordPosition: 2_250,
			sourceSha256: pdfSha,
			originalSha256: pdfSha,
			originalFormat: "pdf",
			pageOptions: '{"direction":"rtl","coverAlone":true}',
			pageOptionsUpdatedAt: 700,
		};
		useLibrary();
		await addBookWithContent(
			book("c0c0c0c1", {
				...pageBook,
				title: "One Piece 01",
				filePath: `originals/${pdfSha}.pdf`,
			}),
			"",
		);
		await addBookWithContent(
			book("c0c0c0c2", {
				...pageBook,
				title: "Scan 2019",
				sourceSha256: "d".repeat(64),
				originalSha256: "d".repeat(64),
				filePath: "originals/gone.pdf",
			}),
			"",
		);
		const file = await exportBackup(undefined, async (path) => {
			if (path !== `originals/${pdfSha}.pdf`) throw new Error("ORIGINAL_MISSING");
			return { size: pdf.length, read: async (o, l) => pdf.slice(o, o + l) };
		});
		const zip = await JSZip.loadAsync(await file.arrayBuffer());
		expect(JSON.parse((await zip.file("manifest.json")?.async("string")) ?? "{}").leftOut).toEqual([
			{ bookId: "c0c0c0c2", title: "Scan 2019", reason: "not_here" },
		]);

		const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
		onTestFinished(() => native.mockRestore());
		useLibrary();
		saveClaimedOriginal.mockClear();
		claimedBytes.length = 0;
		const { summary } = await restore(file);
		expect(summary).toMatchObject({ originalsRestored: 1, originalsFailed: 0 });
		expect(saveClaimedOriginal).toHaveBeenCalledTimes(1);
		expect(saveClaimedOriginal.mock.calls[0]?.[0]).toBe("c0c0c0c1");
		expect(new Uint8Array(claimedBytes[0] ?? [])).toEqual(pdf);
		// The file and its hash land on the row with the stored original, in saveClaimedOriginal.
		const { originalSha256: _sha, ...kept } = pageBook;
		expect(await queries.getBook("c0c0c0c1")).toMatchObject(kept);
		// Without its file the book shows the missing-file screen, its place kept.
		expect(await queries.getBook("c0c0c0c2")).toMatchObject({
			...kept,
			sourceSha256: "d".repeat(64),
			filePath: null,
		});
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
		accountTombstones.mockResolvedValueOnce(
			tombstones({
				bookIds: new Set(["b2b2b2b2"]),
				sessionIds: new Set(["r1"]),
				highlightIds: new Set(["h1"]),
				glossaryIds: new Set(["g1"]),
			}),
		);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({
			booksAdded: 1,
			deletedHere: 1,
			sessionsAdded: 0,
			highlightsAdded: 0,
			glossaryAdded: 0,
		});
		expect((await queries.getBooksForSync()).map((b) => b.id)).toEqual(["b1b1b1b1"]);
		expect(await queries.getAllReadingSessions()).toEqual([]);
		expect(await queries.getAllHighlights()).toEqual([]);
		expect(await queries.getAllEntries()).toEqual([]);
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
			await exportBackup({ format: "lesefluss-backup", version: 4, exportedAt: Date.now() }),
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

	it("caps free text at what sync carries instead of leaving the row out", async () => {
		const long = "x".repeat(2100);
		const tampered = await tamper(backup, async (zip, json) => {
			const highlights = await json("data/highlights.json");
			highlights[0].note = long;
			zip.file("data/highlights.json", JSON.stringify(highlights));
			const sessions = await json("data/readingSessions.json");
			sessions[0].segmentWpm = Array.from({ length: 250 }, () => 300);
			zip.file("data/readingSessions.json", JSON.stringify(sessions));
		});
		useLibrary();
		const { summary } = await restore(tampered);
		expect(summary).toMatchObject({ highlightsAdded: 1, sessionsAdded: 1, rejected: 0 });
		expect((await queries.getAllHighlights())[0]?.note).toBe(long.slice(0, 2000));
	});

	it("counts the rows it still leaves out in the summary", async () => {
		const tampered = await tamper(backup, async (zip, json) => {
			const sessions = await json("data/readingSessions.json");
			sessions.push({ ...sessions[0], sessionId: "r2", mode: "<script>" });
			zip.file("data/readingSessions.json", JSON.stringify(sessions));
		});
		useLibrary();
		const { summary } = await restore(tampered);
		expect(summary.rejected).toBe(1);
	});

	it("restores a book at a later text revision the account does not hold as its first", async () => {
		const tampered = await tamper(backup, async (zip, json) => {
			const books = await json("data/books.json");
			const b2 = books.find((b: { bookId: string }) => b.bookId === "b2b2b2b2");
			Object.assign(b2, { contentRev: 3, contentHash: "a".repeat(64), tokenizerVersion: 2 });
			b2.wordPosition = 5;
			zip.file("data/books.json", JSON.stringify(books));
			const record = await json("books/b2b2b2b2/content.json");
			record.wordIndex = '{"not":"this text"}';
			zip.file("books/b2b2b2b2/content.json", JSON.stringify(record));
		});
		useLibrary();
		accountTombstones.mockResolvedValueOnce(tombstones());
		await restore(tampered);
		expect(await queries.getBook("b2b2b2b2")).toMatchObject({
			contentRev: 1,
			contentHash: null,
			tokenizerVersion: 2,
			wordPosition: 5,
		});
		expect(await getBookWordIndexJson("b2b2b2b2")).toBe(
			JSON.stringify(WordIndex.build(CONTENT, 2).serialize()),
		);

		// The account holds it: its revision is the account's, so it stands.
		useLibrary();
		accountTombstones.mockResolvedValueOnce(tombstones({ liveBookIds: new Set(["b2b2b2b2"]) }));
		await restore(tampered);
		expect(await queries.getBook("b2b2b2b2")).toMatchObject({
			contentRev: 3,
			contentHash: "a".repeat(64),
		});

		// No account answered: a later sign-in may reach the one that holds it, so it stands.
		useLibrary();
		await restore(tampered);
		expect(await queries.getBook("b2b2b2b2")).toMatchObject({
			contentRev: 3,
			contentHash: "a".repeat(64),
		});
	});

	it("completes a book an interrupted run brought in as a first revision", async () => {
		const tampered = await tamper(backup, async (zip, json) => {
			const books = await json("data/books.json");
			const b1 = books.find((b: { bookId: string }) => b.bookId === "b1b1b1b1");
			Object.assign(b1, {
				contentRev: 3,
				contentHash: revisionContentHash(CONTENT, b1.tokenizerVersion),
			});
			zip.file("data/books.json", JSON.stringify(books));
		});
		const library = useLibrary();
		accountTombstones.mockResolvedValueOnce(tombstones());
		await restore(tampered);
		library.raw.prepare("DELETE FROM book_images WHERE book_id = 'b1b1b1b1'").run();
		library.raw.prepare("DELETE FROM highlights").run();

		accountTombstones.mockResolvedValueOnce(tombstones({ liveBookIds: new Set(["b1b1b1b1"]) }));
		const { summary } = await restore(tampered);
		expect(summary).toMatchObject({ heldBack: 0, highlightsAdded: 1 });
		expect(await getBookImages("b1b1b1b1")).toHaveLength(1);
		expect((await queries.getBook("b1b1b1b1"))?.contentRev).toBe(1);
	});

	it("adds the pictures a book already here lacks, and counts the ones it cannot", async () => {
		useLibrary();
		await addBookWithContent(book("b1b1b1b1"), CONTENT, null, null, null, [
			{ key: "/i/map.png", alt: "map", startByte: 0 },
		]);
		const { summary } = await restore(backup);
		expect(summary.imagesFailed).toBe(0);
		expect(await getBookImageData("b1b1b1b1", "/i/map.png")).toBe(
			`data:image/png;base64,${PNG.toString("base64")}`,
		);

		const oversized = await tamper(backup, async (zip) => {
			zip.file(`blobs/${sha(PNG)}.png`, new Uint8Array(4 * 1024 * 1024 + 1));
		});
		useLibrary();
		const again = await restore(oversized);
		expect(again.summary).toMatchObject({ booksAdded: 2, imagesFailed: 1 });
		expect(await getBookImages("b1b1b1b1")).toEqual([]);
	});

	it("keeps the import's limits on links, covers and the picture's own size", async () => {
		const tampered = await tamper(backup, async (zip, json) => {
			const record = await json("books/b1b1b1b1/content.json");
			record.linkRanges = JSON.stringify([
				{ href: "javascript:alert(1)", startWord: 0, endWord: 1 },
				{ href: "https://example.org", startWord: 1, endWord: 2 },
				{ href: "https://example.org", startWord: -1, endWord: 2 },
			]);
			record.coverImage = "javascript:alert(1)";
			record.chapters = '[{"title":5}]';
			Object.assign(record.images[0], { width: 99_999, height: 99_999 });
			zip.file("books/b1b1b1b1/content.json", JSON.stringify(record));
		});
		useLibrary();
		await restore(tampered);
		const content = await getBookContent("b1b1b1b1");
		expect(JSON.parse(content?.linkRanges ?? "null")).toEqual([
			{ href: "https://example.org", startWord: 1, endWord: 2 },
		]);
		expect(content?.coverImage).toBeNull();
		expect(content?.chapters).toBe("[]");
		// The PNG's header is too short to read a size from, so the backup's width stands.
		expect(await getBookImages("b1b1b1b1")).toMatchObject([
			{ width: 99_999, height: 99_999, isLineArt: false },
		]);
	});

	it("refuses a manifest at version 0 and a data file over its size", async () => {
		useLibrary();
		resetRestore();
		await openBackupFile(
			await exportBackup({ format: "lesefluss-backup", version: 0, exportedAt: 1 }),
		);
		expect(getRestoreJob()).toMatchObject({ message: "This file is not a Lesefluss backup." });

		const huge = await tamper(backup, async (zip) => {
			zip.file("data/wishlist.json", `[${" ".repeat(64 * 1024 * 1024)}]`, {
				compression: "DEFLATE",
			});
		});
		resetRestore();
		await openBackupFile(huge);
		expect(getRestoreJob()).toMatchObject({
			status: "failed",
			message: "The backup is damaged (data/wishlist.json).",
		});
	});

	it("refuses a backup that would unpack past its budget", async () => {
		const zip = new Uint8Array(await backup.arrayBuffer());
		patchCompressedSize(zip, "data/wishlist.json", 0x3000_0000);
		useLibrary();
		resetRestore();
		await openBackupFile(new File([zip], "b.zip"));
		expect(getRestoreJob()).toMatchObject({
			status: "failed",
			message: "This backup unpacks to more than it could hold.",
		});
	});

	describe("picking on a device", () => {
		const pickOne = (size: number) =>
			pickFiles.mockResolvedValueOnce({ files: [{ path: "/p/b.zip", name: "b.zip", size }] });

		it("reads the picked zip, and refuses one too large or unreadable with a message", async () => {
			const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
			const fetch = vi.spyOn(globalThis, "fetch");
			onTestFinished(() => {
				native.mockRestore();
				fetch.mockRestore();
			});

			pickOne(4);
			fetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3, 4])));
			const file = await pickBackupFile();
			expect(file?.name).toBe("b.zip");
			expect(file?.size).toBe(4);
			expect(pickFiles).toHaveBeenLastCalledWith(
				expect.objectContaining({ types: expect.arrayContaining(["application/octet-stream"]) }),
			);

			resetRestore();
			pickOne(1024 * 1024 * 1024 + 1);
			expect(await pickBackupFile()).toBeNull();
			expect(getRestoreJob()).toMatchObject({
				status: "failed",
				message: "This backup is larger than 1 GB, too large to restore on this device.",
			});

			resetRestore();
			pickOne(4);
			fetch.mockResolvedValueOnce(new Response("gone", { status: 404 }));
			expect(await pickBackupFile()).toBeNull();
			expect(getRestoreJob()).toMatchObject({
				status: "failed",
				message: "The file could not be read.",
			});
		});
	});

	describe("original files", () => {
		const ORIGINAL = new Uint8Array([80, 75, 3, 4]);
		const withOriginal = () =>
			tamper(backup, async (zip, json) => {
				zip.file(`originals/${sha(ORIGINAL)}.epub`, ORIGINAL);
				const books = await json("data/books.json");
				const b1 = books.find((b: { bookId: string }) => b.bookId === "b1b1b1b1");
				b1.original = { sha256: sha(ORIGINAL) };
				zip.file("data/books.json", JSON.stringify(books));
			});

		it("writes them back on a device, for a new book and one already here without its file", async () => {
			const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
			onTestFinished(() => native.mockRestore());
			const file = await withOriginal();
			useLibrary();
			saveClaimedOriginal.mockClear();
			claimedBytes.length = 0;
			const { summary } = await restore(file);
			expect(summary).toMatchObject({ originalsRestored: 1, originalsNotKept: 0 });
			expect(saveClaimedOriginal).toHaveBeenCalledWith(
				"b1b1b1b1",
				expect.objectContaining({ sha256: sha(ORIGINAL), size: 4, extension: "epub" }),
				"epub",
			);
			expect(claimedBytes).toEqual([[80, 75, 3, 4]]);

			useLibrary();
			await addBookWithContent(book("b1b1b1b1"), CONTENT, null, null, null, null);
			saveClaimedOriginal.mockClear();
			const retry = await restore(file);
			expect(retry.summary.originalsRestored).toBe(1);
			expect(saveClaimedOriginal).toHaveBeenCalledTimes(1);
		});

		it("tries a shared original that failed once only, the other book counted failed too", async () => {
			const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
			onTestFinished(() => native.mockRestore());
			const file = await tamper(await withOriginal(), async (zip, json) => {
				const books = await json("data/books.json");
				const b2 = books.find((b: { bookId: string }) => b.bookId === "b2b2b2b2");
				b2.fileFormat = "epub";
				b2.original = { sha256: sha(ORIGINAL) };
				zip.file("data/books.json", JSON.stringify(books));
			});
			useLibrary();
			saveClaimedOriginal.mockClear();
			saveClaimedOriginal.mockImplementationOnce(async () => null);
			const { summary } = await restore(file);
			expect(saveClaimedOriginal).toHaveBeenCalledTimes(1);
			expect(summary).toMatchObject({ originalsRestored: 0, originalsFailed: 2 });
			expect([...summary.originalsFailedTitles].sort()).toEqual(["Book b1b1b1b1", "Book b2b2b2b2"]);
		});

		it("leaves them in the backup on the web and says so", async () => {
			const file = await withOriginal();
			useLibrary();
			saveClaimedOriginal.mockClear();
			const { summary } = await restore(file);
			expect(summary).toMatchObject({ originalsRestored: 0, originalsNotKept: 1 });
			expect(saveClaimedOriginal).not.toHaveBeenCalled();
		});
	});
});

describe("restoring page marks (LESE-297.3)", () => {
	const PULLED_KEY = "sync_page_marks_pulled_at";
	const marksOf = (library: ReturnType<typeof createTestDb>) =>
		library.raw
			.prepare(
				"SELECT id, book_id, geom, deleted, updated_at, pushed_at FROM page_marks ORDER BY id",
			)
			.all();

	it("brings the marks back, to be pushed, and asks the next pull for every mark", async () => {
		await Preferences.set({ key: PULLED_KEY, value: "123" });
		const library = useLibrary();
		await restore(backup);
		expect(marksOf(library)).toEqual([
			{
				id: "aaaaaaaaaaaaaaa1",
				book_id: "b1b1b1b1",
				geom: '{"pts":[1,2,3,4]}',
				deleted: 0,
				updated_at: 50,
				pushed_at: null,
			},
		]);
		expect((await Preferences.get({ key: PULLED_KEY })).value).toBeNull();
	});

	it("drops malformed and oversized marks and restores the rest", async () => {
		const tampered = await tamper(backup, async (zip, json) => {
			const marks = await json("data/pageMarks.json");
			const good = marks[0];
			marks.push(
				{ ...good, markId: "aaaaaaaaaaaaaaa2", geom: { pts: Array(4002).fill(1) } },
				{ ...good, markId: "aaaaaaaaaaaaaaa3", kind: "text", text: "x".repeat(501) },
				{ ...good, markId: "aaaaaaaaaaaaaaa4", geom: { pts: [1, 2, 99_999, 4] } },
				{ ...good, markId: "<img onerror=x>" },
				{ ...good, markId: "aaaaaaaaaaaaaaa5", page: 2 },
				"junk",
			);
			zip.file("data/pageMarks.json", JSON.stringify(marks));
		});
		const opened = await openBackup(tampered);
		expect(opened.rejected).toBe(5);
		const library = useLibrary();
		const { summary } = await restore(tampered);
		expect(summary).toMatchObject({ booksAdded: 2, rejected: 5 });
		expect(marksOf(library).map((m) => (m as { id: string }).id)).toEqual([
			"aaaaaaaaaaaaaaa1",
			"aaaaaaaaaaaaaaa5",
		]);
	});

	it("a damaged marks file costs the marks only; a backup without one restores without marks", async () => {
		const damaged = await tamper(backup, async (zip) => {
			zip.file("data/pageMarks.json", "{");
		});
		let library = useLibrary();
		expect((await restore(damaged)).summary).toMatchObject({ booksAdded: 2, rejected: 1 });
		expect(marksOf(library)).toEqual([]);

		const older = await tamper(backup, async (zip) => {
			zip.remove("data/pageMarks.json");
		});
		library = useLibrary();
		expect((await restore(older)).summary).toMatchObject({ booksAdded: 2, rejected: 0 });
		expect(marksOf(library)).toEqual([]);
	});

	it("keeps a mark erased here erased and one changed here later as it is", async () => {
		const library = useLibrary();
		await restore(backup);
		library.raw.exec(
			"UPDATE page_marks SET deleted = 1, updated_at = 10 WHERE id = 'aaaaaaaaaaaaaaa1'",
		);
		await restore(backup);
		expect(marksOf(library)).toMatchObject([{ deleted: 1, updated_at: 10 }]);

		library.raw.exec(
			`UPDATE page_marks SET deleted = 0, geom = '{"pts":[9,9,9,9]}', updated_at = 60, pushed_at = 60`,
		);
		await restore(backup);
		expect(marksOf(library)).toMatchObject([{ geom: '{"pts":[9,9,9,9]}', pushed_at: 60 }]);
	});

	it("leaves out marks of a book not restored here", async () => {
		const library = useLibrary();
		const tampered = await tamper(backup, async (zip, json) => {
			const marks = await json("data/pageMarks.json");
			marks.push({ ...marks[0], markId: "aaaaaaaaaaaaaaa6", bookId: "0000f00d" });
			zip.file("data/pageMarks.json", JSON.stringify(marks));
		});
		await restore(tampered);
		expect(marksOf(library).map((m) => (m as { id: string }).id)).toEqual(["aaaaaaaaaaaaaaa1"]);
	});
});

/** The backup's b1 anchors, CONTENT words: position 4 "Second", h1 1-2, bookmark 3, session 0-4. */
describe("restoring into a library that holds another text revision of a book", () => {
	const OPENED = "# One\n\nA new opening line.\n\nFirst paragraph here.\n\nSecond paragraph here.";

	async function useLibraryHolding(
		content: string,
		rev: number,
		over: Record<string, unknown> = {},
	) {
		const library = useLibrary();
		await addBookWithContent(
			book("b1b1b1b1", { wordPosition: 1, updatedAt: 50, ...over }),
			content,
			null,
			null,
			null,
			null,
		);
		library.raw.prepare("UPDATE books SET content_rev = ? WHERE id = 'b1b1b1b1'").run(rev);
		return library;
	}

	async function anchors(library: ReturnType<typeof createTestDb>) {
		const b1 = await queries.getBook("b1b1b1b1");
		const content = await getBookContent("b1b1b1b1");
		const one = (q: string) => library.raw.prepare(q).get();
		return {
			contentRev: b1?.contentRev,
			content: content?.content,
			wordPosition: b1?.wordPosition,
			highlight: one("SELECT start_word, end_word FROM highlights WHERE id = 'h1'"),
			bookmark: one("SELECT word FROM bookmarks WHERE id = 'bm1'"),
			session: one("SELECT start_word, end_word FROM reading_sessions WHERE id = 'r1'"),
		};
	}

	it("backup older than the app: the position, highlight, bookmark and sitting land on the same words of the newer text", async () => {
		const library = await useLibraryHolding(OPENED, 2);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ heldBack: 0, highlightsAdded: 1, positionsUpdated: 1 });
		expect(summary.heldBackTitles).toEqual([]);
		expect(summary.approximateTitles).toEqual([]);
		expect(await anchors(library)).toEqual({
			contentRev: 2,
			content: OPENED,
			wordPosition: 8,
			highlight: { start_word: 5, end_word: 6 },
			bookmark: { word: 7 },
			session: { start_word: 0, end_word: 8 },
		});
	});

	it("backup newer than the app: its anchors are counted back into the older text held here", async () => {
		const newer = await tamper(backup, async (zip, json) => {
			const books = await json("data/books.json");
			const b1 = books.find((b: { bookId: string }) => b.bookId === "b1b1b1b1");
			Object.assign(b1, { contentRev: 3, contentHash: revisionContentHash(CONTENT, 1) });
			zip.file("data/books.json", JSON.stringify(books));
		});
		const library = await useLibraryHolding(OPENED, 2);
		const { summary } = await restore(newer);
		expect(summary.heldBack).toBe(0);
		expect(await anchors(library)).toEqual({
			contentRev: 2,
			content: OPENED,
			wordPosition: 8,
			highlight: { start_word: 5, end_word: 6 },
			bookmark: { word: 7 },
			session: { start_word: 0, end_word: 8 },
		});
	});

	it("same revision: the anchors land as the backup has them", async () => {
		const library = await useLibraryHolding(CONTENT, 1);
		await restore(backup);
		expect(await anchors(library)).toMatchObject({
			contentRev: 1,
			wordPosition: 4,
			highlight: { start_word: 1, end_word: 2 },
			bookmark: { word: 3 },
		});
	});

	it("identity revision in between: the same text at a later revision takes the anchors word for word", async () => {
		const library = await useLibraryHolding(CONTENT, 2);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ heldBack: 0, booksAdded: 1, highlightsAdded: 1 });
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			wordPosition: 4,
			highlight: { start_word: 1, end_word: 2 },
			bookmark: { word: 3 },
			session: { start_word: 0, end_word: 4 },
		});
	});

	it("tokenizer v1 backup into a book retokenized to v2: the anchors move past the heading mark v2 counts", async () => {
		const library = await useLibraryHolding(CONTENT, 2, { tokenizerVersion: 2 });
		const { summary } = await restore(backup);
		expect(summary.heldBack).toBe(0);
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			wordPosition: 5,
			highlight: { start_word: 2, end_word: 3 },
			bookmark: { word: 4 },
		});
	});

	it("book deleted on the server: its entry is not restored, and its highlight and bookmark, which the account kept, count the words held here", async () => {
		const library = await useLibraryHolding(OPENED, 2);
		accountTombstones.mockResolvedValueOnce(
			tombstones({ bookIds: new Set(["b1b1b1b1"]), liveBookIds: new Set(["b2b2b2b2"]) }),
		);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ deletedHere: 1, heldBack: 0 });
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			content: OPENED,
			wordPosition: 1,
			highlight: { start_word: 5, end_word: 6 },
			bookmark: { word: 7 },
		});
	});

	it("restore twice: the second run adds nothing and moves nothing", async () => {
		const library = await useLibraryHolding(OPENED, 2);
		await restore(backup);
		const first = await anchors(library);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ highlightsAdded: 0, positionsUpdated: 0, heldBack: 0 });
		expect(await anchors(library)).toEqual(first);
		expect(library.raw.prepare("SELECT count(*) AS n FROM highlights").get()).toEqual({ n: 1 });
		expect(library.raw.prepare("SELECT count(*) AS n FROM bookmarks").get()).toEqual({ n: 1 });
	});

	it("restore while the book is open in the reader: a backup never replaces the held text, and the position merges as a pull's does", async () => {
		const { holdBookText } = await import("../../book-text-holds");
		const library = await useLibraryHolding(OPENED, 2);
		const release = holdBookText("b1b1b1b1");
		onTestFinished(release);
		const { summary } = await restore(backup);
		expect(summary.heldBack).toBe(0);
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			content: OPENED,
			wordPosition: 8,
			highlight: { start_word: 5, end_word: 6 },
		});
	});

	it("a further, newer position here stays, and the backup's highlight and bookmark still land on the held text's words", async () => {
		const library = await useLibraryHolding(OPENED, 2, { wordPosition: 9, updatedAt: 200 });
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ heldBack: 0, keptNewer: 1, highlightsAdded: 1 });
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			wordPosition: 9,
			highlight: { start_word: 5, end_word: 6 },
			bookmark: { word: 7 },
		});
	});

	it("the same revision number holding another text: a revision made apart from the backup's is aligned, not taken word for word", async () => {
		const hashed = await tamper(backup, async (zip, json) => {
			const books = await json("data/books.json");
			const b1 = books.find((b: { bookId: string }) => b.bookId === "b1b1b1b1");
			Object.assign(b1, { contentRev: 2, contentHash: revisionContentHash(CONTENT, 1) });
			zip.file("data/books.json", JSON.stringify(books));
		});
		const library = await useLibraryHolding(OPENED, 2);
		library.raw
			.prepare("UPDATE books SET content_hash = ? WHERE id = 'b1b1b1b1'")
			.run(revisionContentHash(OPENED, 1));
		await restore(hashed);
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			wordPosition: 8,
			highlight: { start_word: 5, end_word: 6 },
			bookmark: { word: 7 },
		});
	});

	it("a highlight whose first word the held text lacks: it is kept beside its words and the summary names the book", async () => {
		const cut = "# One\n\nparagraph here.\n\nSecond paragraph here.";
		const library = await useLibraryHolding(cut, 2);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ heldBack: 0, highlightsAdded: 1 });
		expect(summary.approximateTitles).toEqual(["Book b1b1b1b1"]);
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			content: cut,
			wordPosition: 3,
			highlight: { start_word: 1, end_word: 1 },
		});
	});

	async function withPositionOnFirst() {
		return tamper(backup, async (zip, json) => {
			const books = await json("data/books.json");
			const b1 = books.find((b: { bookId: string }) => b.bookId === "b1b1b1b1");
			Object.assign(b1, { wordPosition: 1 });
			zip.file("data/books.json", JSON.stringify(books));
		});
	}

	it("a position whose word the held text lacks: it lands beside it a stamp earlier, and the summary names the book", async () => {
		const cut = "# One\n\nparagraph here.\n\nSecond paragraph here.";
		const library = await useLibraryHolding(cut, 2);
		const { summary } = await restore(await withPositionOnFirst());
		expect(summary.approximateTitles).toEqual(["Book b1b1b1b1"]);
		expect(await anchors(library)).toMatchObject({ contentRev: 2, wordPosition: 1 });
		expect(library.raw.prepare("SELECT updated_at FROM books WHERE id = 'b1b1b1b1'").get()).toEqual(
			{
				updated_at: 99,
			},
		);
	});

	it("a position only near its word yields to an exact one of the same read held here", async () => {
		const cut = "# One\n\nparagraph here.\n\nSecond paragraph here.";
		const library = await useLibraryHolding(cut, 2, { wordPosition: 0, updatedAt: 99 });
		await restore(await withPositionOnFirst());
		expect(await anchors(library)).toMatchObject({ contentRev: 2, wordPosition: 0 });
	});

	it("the same revision number holding a text too far apart: the book is held back, none of its anchors land word for word", async () => {
		const other = Array.from({ length: 40 }, (_, i) => `unrelated${i}`).join(" ");
		const hashed = await tamper(backup, async (zip, json) => {
			const books = await json("data/books.json");
			const b1 = books.find((b: { bookId: string }) => b.bookId === "b1b1b1b1");
			Object.assign(b1, { contentRev: 2, contentHash: revisionContentHash(CONTENT, 1) });
			zip.file("data/books.json", JSON.stringify(books));
		});
		const library = await useLibraryHolding(other, 2);
		library.raw
			.prepare("UPDATE books SET content_hash = ? WHERE id = 'b1b1b1b1'")
			.run(revisionContentHash(other, 1));
		const { summary } = await restore(hashed);
		expect(summary).toMatchObject({ heldBack: 1, highlightsAdded: 0 });
		expect(summary.heldBackTitles).toEqual(["Book b1b1b1b1"]);
		expect(await anchors(library)).toMatchObject({
			wordPosition: 1,
			highlight: undefined,
			bookmark: undefined,
			session: undefined,
		});
	});

	it("texts too far apart: the book is held back by title, nothing of it changes, and the backup keeps it for a retry", async () => {
		const other = Array.from({ length: 40 }, (_, i) => `unrelated${i}`).join(" ");
		const library = await useLibraryHolding(other, 2);
		const { summary } = await restore(backup);
		expect(summary).toMatchObject({ heldBack: 1, booksAdded: 1, highlightsAdded: 0 });
		expect(summary.heldBackTitles).toEqual(["Book b1b1b1b1"]);
		expect(await anchors(library)).toMatchObject({
			contentRev: 2,
			content: other,
			wordPosition: 1,
			highlight: undefined,
			bookmark: undefined,
			session: undefined,
		});
		expect((await restore(backup)).summary.heldBackTitles).toEqual(["Book b1b1b1b1"]);
	});
});
