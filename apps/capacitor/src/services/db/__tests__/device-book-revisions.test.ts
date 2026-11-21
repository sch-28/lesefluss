// @vitest-environment node
import { type EqualRun, WordIndex, wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => {
		raw.exec("BEGIN");
		try {
			const result = await fn(db);
			raw.exec("COMMIT");
			return result;
		} catch (err) {
			raw.exec("ROLLBACK");
			throw err;
		}
	},
}));
afterAll(close);

const { takeInBookRevision } = await import("../queries/book-revision-intake");
const { addServerBookWithContent, deleteBook, hardDeleteBook } = await import("../queries/books");
const {
	getDeviceBookRevision,
	getDeviceRev,
	getDeviceStreamVersion,
	recordDeviceBookRevision,
	recordMultiBookRevision,
} = await import("../queries/device-book-revisions");
const { clearAllDevices, forgetDevice } = await import("../queries/devices");

const REV1 = "One two three four five.";
const REV2 = "One two four five.";
const REV3 = "Zero one two four five.";
const MAP_1_2: EqualRun[] = [
	{ from: 0, to: 0, length: 2 },
	{ from: 3, to: 2, length: 2 },
];
const MAP_2_3: EqualRun[] = [{ from: 0, to: 1, length: 4 }];

async function seed(id: string, isActive = false) {
	await addServerBookWithContent(
		{
			id,
			title: id,
			fileFormat: "txt",
			size: REV1.length,
			wordPosition: wordPos(0),
			wordCount: WordIndex.build(REV1).wordCount,
			isActive,
			addedAt: 1,
			updatedAt: 1,
			metadataUpdatedAt: 1,
		},
		REV1,
		null,
		null,
		null,
	);
}

const intake = (bookId: string, fromRev: number, content: string, maps: EqualRun[][]) =>
	takeInBookRevision({
		bookId,
		fromRev,
		toRev: fromRev + maps.length,
		content,
		chapters: null,
		linkRanges: null,
		tokenizerVersion: 1,
		maps,
	});

const D1 = "64:E8:33:4B:51:7E";
const D2 = "24:0A:C4:00:11:22";

beforeEach(() => {
	raw.exec("DELETE FROM book_content; DELETE FROM books; DELETE FROM device_book_revisions;");
});

describe("device book revisions", () => {
	it("keeps the sent revision's index and every map until the book is sent again", async () => {
		await seed("aaaaaaaa");
		await recordDeviceBookRevision(D1, "aaaaaaaa", 1);
		await intake("aaaaaaaa", 1, REV2, [MAP_1_2]);
		await intake("aaaaaaaa", 2, REV3, [MAP_2_3]);

		const row = await getDeviceBookRevision(D1, "aaaaaaaa");
		expect(row).toMatchObject({ contentRev: 1, maps: [MAP_1_2, MAP_2_3] });
		expect(row?.wordIndex).toEqual(WordIndex.build(REV1).serialize());

		await recordDeviceBookRevision(D1, "aaaaaaaa", 3);
		expect(await getDeviceBookRevision(D1, "aaaaaaaa")).toEqual({
			bookId: "aaaaaaaa",
			contentRev: 3,
			wordIndex: null,
			maps: [],
		});
	});

	it("carries each device on its own revision, one behind the other", async () => {
		await seed("aaaaaaaa");
		await recordDeviceBookRevision(D1, "aaaaaaaa", 1);
		await intake("aaaaaaaa", 1, REV2, [MAP_1_2]);
		await recordDeviceBookRevision(D2, "aaaaaaaa", 2);
		await intake("aaaaaaaa", 2, REV3, [MAP_2_3]);

		expect(await getDeviceBookRevision(D1, "aaaaaaaa")).toMatchObject({
			contentRev: 1,
			wordIndex: WordIndex.build(REV1).serialize(),
			maps: [MAP_1_2, MAP_2_3],
		});
		expect(await getDeviceBookRevision(D2, "aaaaaaaa")).toMatchObject({
			contentRev: 2,
			wordIndex: WordIndex.build(REV2).serialize(),
			maps: [MAP_2_3],
		});
	});

	it("records nothing for a book no device holds", async () => {
		await seed("aaaaaaaa");
		await intake("aaaaaaaa", 1, REV2, [MAP_1_2]);
		expect(await getDeviceBookRevision(D1, "aaaaaaaa")).toBeNull();
	});

	it("drops a device's other book when it is sent one, and leaves other devices alone", async () => {
		await seed("aaaaaaaa");
		await seed("bbbbbbbb");
		await recordDeviceBookRevision(D1, "aaaaaaaa", 1);
		await recordDeviceBookRevision(D2, "aaaaaaaa", 1);
		await recordDeviceBookRevision(D1, "bbbbbbbb", 1);
		expect(await getDeviceBookRevision(D1, "aaaaaaaa")).toBeNull();
		expect(await getDeviceRev(D1, "bbbbbbbb")).toBe(1);
		expect(await getDeviceRev(D2, "aaaaaaaa")).toBe(1);
	});

	it("drops the rows with the book, deleted or wiped", async () => {
		await seed("aaaaaaaa");
		await seed("bbbbbbbb");
		await recordDeviceBookRevision(D1, "aaaaaaaa", 1);
		await recordDeviceBookRevision(D2, "bbbbbbbb", 1);
		await deleteBook("aaaaaaaa");
		await hardDeleteBook("bbbbbbbb");
		expect(await getDeviceBookRevision(D1, "aaaaaaaa")).toBeNull();
		expect(await getDeviceBookRevision(D2, "bbbbbbbb")).toBeNull();
	});

	it("keeps a multi-book device's other books when it is sent one", async () => {
		await recordMultiBookRevision("m", "a", 1, 1);
		await recordMultiBookRevision("m", "b", 2, 1);
		await recordMultiBookRevision("m", "a", 3, 1);
		expect([await getDeviceRev("m", "a"), await getDeviceRev("m", "b")]).toEqual([3, 2]);
	});

	it("keeps the word-list stream each book was sent in, an unknown one as stream 1", async () => {
		await recordMultiBookRevision("m", "a", 1, 2);
		await recordMultiBookRevision("m", "b", 1, null);
		expect(await getDeviceStreamVersion("m", "a")).toBe(2);
		expect(await getDeviceStreamVersion("m", "b")).toBe(1);
		expect(await getDeviceStreamVersion("m", "c")).toBeNull();
		await recordMultiBookRevision("m", "a", 2, 1);
		expect(await getDeviceStreamVersion("m", "a")).toBe(1);
	});

	it("drops a device's rows when it is forgotten, and every row on clear-all", async () => {
		await recordMultiBookRevision("m", "a", 1, 1);
		await recordDeviceBookRevision("s", "a", 1);
		await forgetDevice("m");
		expect([await getDeviceRev("m", "a"), await getDeviceRev("s", "a")]).toEqual([null, 1]);
		await clearAllDevices();
		expect(await getDeviceRev("s", "a")).toBeNull();
	});

	it("reads unreadable stored maps as none, so they cannot reach a revision", async () => {
		await seed("aaaaaaaa");
		await recordDeviceBookRevision(D1, "aaaaaaaa", 1);
		raw.prepare("UPDATE device_book_revisions SET maps = '[[{\"from\":-1}]]'").run();
		expect((await getDeviceBookRevision(D1, "aaaaaaaa"))?.maps).toEqual([]);
	});
});

describe("migration 0064", () => {
	it("records the active book on each paired single-book device when the app upgrades", () => {
		const before = createTestDb({ stopBefore: "0064_device_book_revisions" });
		before.raw.exec(
			"INSERT INTO books (id, title, added_at, updated_at, is_active, content_rev) VALUES ('aaaaaaaa', 'a', 1, 1, 1, 1), ('bbbbbbbb', 'b', 1, 1, 0, 1)",
		);
		before.raw.exec(
			`INSERT INTO devices (id, name, last_connected, descriptor_id) VALUES ('${D1}', 'esp', 1, NULL), ('${D2}', 'nano', 1, 'rsvpnano-multi-book-v1')`,
		);
		applyMigration(before.raw, "0064_device_book_revisions");
		expect(
			before.raw
				.prepare("SELECT id, device_id, book_id, content_rev FROM device_book_revisions")
				.all(),
		).toEqual([{ id: `${D1} aaaaaaaa`, device_id: D1, book_id: "aaaaaaaa", content_rev: 1 }]);
		before.close();
	});
});
