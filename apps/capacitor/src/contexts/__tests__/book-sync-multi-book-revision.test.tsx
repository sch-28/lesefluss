import { type EqualRun, utf8ByteLength, WordIndex, wordPos } from "@lesefluss/core";
import { act } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../services/db/__tests__/test-db";
import { flush, type Rendered, render } from "../../test/render";

// A multi-book device counts positions in words of the copy it was sent. After
// the app takes in later revisions, its words must reach the app through the
// kept maps, never scaled by the new text's word count.

const { db, raw, close } = createTestDb();
vi.mock("../../services/db/index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T,>(fn: (tx: typeof db) => Promise<T>) => {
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

const ID = "57569a1c";
const DEVICE = "AA:BB:CC:DD:EE:FF";

const mocks = vi.hoisted(() => ({
	adapter: {
		read: vi.fn(),
		write: vi.fn(async (_char: string, _value: unknown) => ({ success: true })),
		transferFile: vi.fn(async () => ({ success: true })),
	},
	library: { hash: "", words: 0 },
}));

vi.mock("@capacitor-community/bluetooth-le", () => ({
	BleClient: {
		startNotifications: vi.fn(async () => {}),
		stopNotifications: vi.fn(async () => {}),
	},
}));
vi.mock("../../services/ble", () => ({ ble: {} }));
vi.mock("../../services/ble-transport", () => ({ createBleAdapter: () => mocks.adapter }));
vi.mock("../../utils/log", () => ({
	log: Object.assign(vi.fn(), { warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../ble-context", () => ({
	useBLE: () => ({
		isConnected: true,
		onConnected: () => {},
		connectedDescriptorId: "rsvpnano-multi-book-v1",
		connectedDevice: { deviceId: "AA:BB:CC:DD:EE:FF" },
	}),
}));
vi.mock("../device-library-context", () => ({
	useDeviceLibrary: () => ({
		snapshot: {
			kind: "multi",
			library: [{ ...mocks.library, title: "", author: "", progressWords: 0, category: "book" }],
			activeHash: mocks.library.hash,
		},
		refresh: vi.fn(async () => {}),
	}),
}));

const { computeOnDeviceHash } = await import("../../services/devices/hash");
const {
	addServerBookWithContent,
	getBook,
	takeInBookRevision,
	getDeviceBookRevision,
	getDeviceStreamVersion,
} = await import("../../services/db/queries").then((m) => m.queries);
const { forgetDevice } = await import("../../services/db/queries/devices");
const { BookSyncProvider, useBookSync } = await import("../book-sync-context");

const REV1 = "One two three four five six seven eight nine ten.";
// "four" is gone, "new words" came in before "eight".
const REV2 = "One two three five six seven new words eight nine ten.";
const REV1_TO_2: EqualRun[] = [
	{ from: 0, to: 0, length: 3 },
	{ from: 4, to: 3, length: 3 },
	{ from: 7, to: 8, length: 3 },
];
const REV3 = `Prologue here. ${REV2}`;
const REV2_TO_3: EqualRun[] = [{ from: 0, to: 2, length: 11 }];

const index = (text: string) => WordIndex.build(text);
const wordOf = (text: string, word: string) =>
	index(text)
		.listEntries()
		.findIndex((e) => e.word.replace(/\W/g, "") === word);
const wordAt = (text: string, pos: number) => index(text).wordAt(wordPos(pos)).word;
const HASH = computeOnDeviceHash(ID, "book");

let ctx: ReturnType<typeof useBookSync>;
function Probe() {
	ctx = useBookSync();
	return null;
}
let view: Rendered | undefined;

async function connect() {
	view ??= await render(
		<BookSyncProvider>
			<Probe />
		</BookSyncProvider>,
	);
	await flush();
}

async function seed(wordPosition = 0) {
	await addServerBookWithContent(
		{
			id: ID,
			title: "Counting",
			fileFormat: "txt",
			size: utf8ByteLength(REV1),
			wordPosition: wordPos(wordPosition),
			wordCount: index(REV1).wordCount,
			isActive: false,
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

const intake = (fromRev: number, toRev: number, content: string, maps: EqualRun[][]) =>
	takeInBookRevision({
		bookId: ID,
		fromRev,
		toRev,
		content,
		chapters: null,
		linkRanges: null,
		tokenizerVersion: 1,
		maps,
	});

async function takeInRev2AndRev3() {
	expect(await intake(1, 2, REV2, [REV1_TO_2])).toBe(true);
	expect(await intake(2, 3, REV3, [REV2_TO_3])).toBe(true);
}

async function deviceReportsWord(word: number) {
	mocks.adapter.read.mockResolvedValue({ success: true, data: { hash: HASH, wordIndex: word } });
	await connect();
	await act(() => ctx.syncPosition());
	await flush();
}

const positionWrites = () =>
	mocks.adapter.write.mock.calls.filter(([char]) => char === "position").map(([, v]) => v);

beforeEach(() => {
	raw.exec("DELETE FROM book_content; DELETE FROM books; DELETE FROM device_book_revisions;");
	mocks.library.hash = HASH;
	mocks.library.words = index(REV1).wordCount;
});

afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

describe("multi-book device holding an older revision", () => {
	it("records the revision it was sent and keeps other books' rows", async () => {
		raw
			.prepare(
				"INSERT INTO device_book_revisions (id, device_id, book_id, content_rev, maps) VALUES (?, ?, 'other', 4, '[]')",
			)
			.run(`${DEVICE} other`, DEVICE);
		await seed();
		await connect();
		await act(() => ctx.transferBook(ID));

		expect(await getDeviceBookRevision(DEVICE, ID)).toMatchObject({ contentRev: 1 });
		expect(await getDeviceBookRevision(DEVICE, "other")).toMatchObject({ contentRev: 4 });
	});

	it("places the device's word on the same word of the app's text", async () => {
		await seed();
		await connect();
		await act(() => ctx.transferBook(ID));
		await takeInRev2AndRev3();

		await deviceReportsWord(wordOf(REV1, "seven"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("seven");
	});

	it("sends the app's position as a word of the copy the device holds", async () => {
		await seed();
		await connect();
		await act(() => ctx.transferBook(ID));
		await takeInRev2AndRev3();
		raw.prepare("UPDATE books SET word_position = ?").run(wordOf(REV3, "nine"));
		mocks.adapter.write.mockClear();

		await act(() => ctx.pushPosition(ID, wordOf(REV3, "nine")));

		expect(positionWrites()).toEqual([{ hash: HASH, wordIndex: wordOf(REV1, "nine") }]);
	});

	it("records a book sent before rows were kept, so a later revision still maps", async () => {
		await seed();
		await deviceReportsWord(wordOf(REV1, "two"));
		expect(await getDeviceBookRevision(DEVICE, ID)).toMatchObject({ contentRev: 1 });

		await takeInRev2AndRev3();
		await deviceReportsWord(wordOf(REV1, "seven"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("seven");
	});

	it("exchanges no position for a book past its first revision with no record of the device's", async () => {
		await seed(wordOf(REV1, "two"));
		await takeInRev2AndRev3();
		const before = await getBook(ID);

		await deviceReportsWord(wordOf(REV1, "nine"));
		await act(() => ctx.pushPosition(ID, wordOf(REV3, "two")));

		expect(await getBook(ID)).toMatchObject({
			wordPosition: before?.wordPosition,
			updatedAt: before?.updatedAt,
		});
		expect(positionWrites()).toEqual([]);
	});

	it("forgets the device's revision rows with the device", async () => {
		await seed();
		await connect();
		await act(() => ctx.transferBook(ID));
		await forgetDevice(DEVICE);
		expect(await getDeviceBookRevision(DEVICE, ID)).toBeNull();
	});
});

describe("multi-book device holding another word-list stream", () => {
	it("leaves a copy in the stream its book still gets", async () => {
		await seed();
		await connect();
		await act(() => ctx.transferBook(ID));
		expect(await getDeviceStreamVersion(DEVICE, ID)).toBe(1);
		mocks.adapter.transferFile.mockClear();

		await deviceReportsWord(wordOf(REV1, "two"));

		expect(mocks.adapter.transferFile).not.toHaveBeenCalled();
	});

	it("leaves a v1 copy sent before streams were kept", async () => {
		await seed();
		await deviceReportsWord(wordOf(REV1, "two"));
		expect(mocks.adapter.transferFile).not.toHaveBeenCalled();
	});

	it("saves the device's word, then sends the book again in its stream at that word", async () => {
		await seed(wordOf(REV1, "two"));
		await connect();
		await act(() => ctx.transferBook(ID));
		raw.prepare("UPDATE books SET tokenizer_version = 2").run();
		mocks.adapter.transferFile.mockClear();
		mocks.adapter.write.mockClear();

		await deviceReportsWord(wordOf(REV1, "seven"));

		expect(wordAt(REV1, (await getBook(ID))?.wordPosition ?? -1)).toBe("seven");
		expect(mocks.adapter.transferFile).toHaveBeenCalledTimes(1);
		expect(await getDeviceStreamVersion(DEVICE, ID)).toBe(2);
		expect(positionWrites()).toEqual([{ hash: HASH, wordIndex: wordOf(REV1, "seven") }]);

		mocks.adapter.transferFile.mockClear();
		await deviceReportsWord(wordOf(REV1, "seven"));
		expect(mocks.adapter.transferFile).not.toHaveBeenCalled();
	});
});
