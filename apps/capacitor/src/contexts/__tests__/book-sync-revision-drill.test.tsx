import { alignTexts, type EqualRun, utf8ByteLength, WordIndex, wordPos } from "@lesefluss/core";
import { act } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../services/db/__tests__/test-db";
import { flush, type Rendered, render } from "../../test/render";

// The single-book ESP32 counts positions as byte offsets into the text it was
// sent. This drill sends rev 1, takes in rev 2 and rev 3 on later syncs, and
// connects again: the device's rev-1 offset must land on the same word of rev 3.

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
const D1 = "64:E8:33:4B:51:7E";
const D2 = "24:0A:C4:00:11:22";
const TITLE = "Counting";

const mocks = vi.hoisted(() => ({
	ble: {
		readStorage: vi.fn(),
		readPosition: vi.fn(),
		writePosition: vi.fn(async (_byte: number) => ({ success: true })),
		transferBook: vi.fn(async (_content: string, _id: string) => ({ success: true })),
	},
	warn: vi.fn(),
	deviceId: "64:E8:33:4B:51:7E" as string,
}));

vi.mock("@capacitor-community/bluetooth-le", () => ({ BleClient: {} }));
vi.mock("../../services/ble", () => ({ ble: mocks.ble }));
vi.mock("../../services/ble-transport", () => ({ createBleAdapter: vi.fn() }));
vi.mock("../../utils/log", () => ({
	log: Object.assign(vi.fn(), { warn: mocks.warn, error: vi.fn() }),
}));
vi.mock("../ble-context", () => ({
	useBLE: () => ({
		isConnected: true,
		onConnected: () => {},
		connectedDescriptorId: "lesefluss-single-book-v1",
		connectedDevice: { deviceId: mocks.deviceId },
	}),
}));
vi.mock("../device-library-context", () => ({
	useDeviceLibrary: () => ({ snapshot: { kind: "none" }, refresh: vi.fn() }),
}));

const { isBookTextHeld } = await import("../../services/book-text-holds");
const { addServerBookWithContent, getBook, takeInBookRevision, getDeviceBookRevision } =
	await import("../../services/db/queries").then((m) => m.queries);
const { BookSyncProvider, useBookSync } = await import("../book-sync-context");

function align(from: string, to: string): EqualRun[] {
	const result = alignTexts({ text: from }, { text: to });
	if (!result.ok) throw new Error(result.message);
	return result.runs;
}

const REV1 = "One two three four five six seven eight nine ten.";
// "four" is gone, "new words" came in before "eight".
const REV2 = "One two three five six seven new words eight nine ten.";
const REV1_TO_2 = align(REV1, REV2);
// A prologue in front: every word moves on by two.
const REV3 = `Prologue here. ${REV2}`;
const REV2_TO_3 = align(REV2, REV3);

const index = (text: string) => WordIndex.build(text);
const wordOf = (text: string, word: string) =>
	index(text)
		.listEntries()
		.findIndex((e) => e.word.replace(/\W/g, "") === word);
const byteAt = (text: string, word: string) => index(text).byteOf(wordPos(wordOf(text, word)));
const wordAt = (text: string, pos: number) => index(text).wordAt(wordPos(pos)).word;

let ctx: ReturnType<typeof useBookSync>;
function Probe() {
	ctx = useBookSync();
	return null;
}
let view: Rendered | undefined;

async function seed(wordPosition = 0) {
	await addServerBookWithContent(
		{
			id: ID,
			title: TITLE,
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

async function connect() {
	view ??= await render(
		<BookSyncProvider>
			<Probe />
		</BookSyncProvider>,
	);
	await flush();
}

function disconnect() {
	view?.unmount();
	view = undefined;
}

async function sendBook() {
	await connect();
	await act(() => ctx.transferBook(ID));
	await flush();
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

async function takeInRev2AndRev3OnLaterSyncs() {
	expect(await intake(1, 2, REV2, [REV1_TO_2])).toBe(true);
	expect(await intake(2, 3, REV3, [REV2_TO_3])).toBe(true);
}

async function deviceReportsByte(byte: number) {
	mocks.ble.readPosition.mockResolvedValue({ success: true, data: byte });
	await connect();
	await act(() => ctx.syncPosition());
	await flush();
}

beforeEach(() => {
	raw.exec(
		"DELETE FROM book_content; DELETE FROM books; DELETE FROM device_book_revisions; DELETE FROM reading_sessions;",
	);
	mocks.ble.readStorage.mockResolvedValue({
		success: true,
		data: { free_bytes: 1, total_bytes: 2, book_hash: ID, title: TITLE },
	});
});

afterEach(() => {
	mocks.deviceId = D1;
	disconnect();
	vi.clearAllMocks();
});

describe("single-book device after a revision bump (LESE-72.8)", () => {
	it("works from the aligner's maps for the deleted, inserted and prepended words", () => {
		expect(REV1_TO_2).toEqual([
			{ from: 0, to: 0, length: 3 },
			{ from: 4, to: 3, length: 3 },
			{ from: 7, to: 8, length: 3 },
		]);
		expect(REV2_TO_3).toEqual([{ from: 0, to: 2, length: 11 }]);
	});

	it("stores the device's rev-1 word on the same word of rev 3, then sends rev 3", async () => {
		await seed(2);
		await sendBook();
		expect(mocks.ble.transferBook).toHaveBeenLastCalledWith(REV1, ID, expect.any(Function), TITLE);
		await takeInRev2AndRev3OnLaterSyncs();
		mocks.ble.transferBook.mockClear();
		mocks.ble.writePosition.mockClear();

		await deviceReportsByte(byteAt(REV1, "seven"));

		const book = await getBook(ID);
		expect(book?.contentRev).toBe(3);
		expect(wordAt(REV3, book?.wordPosition ?? -1)).toBe("seven");
		expect(mocks.ble.transferBook).toHaveBeenCalledWith(REV3, ID, expect.any(Function), TITLE);
		expect(mocks.ble.writePosition).toHaveBeenLastCalledWith(byteAt(REV3, "seven"));
		expect(await getDeviceBookRevision(mocks.deviceId, ID)).toMatchObject({
			contentRev: 3,
			wordIndex: null,
			maps: [],
		});
	});

	it("continues on rev 3 with plain byte offsets once the device caught up", async () => {
		await seed();
		await sendBook();
		await takeInRev2AndRev3OnLaterSyncs();
		await deviceReportsByte(byteAt(REV1, "five"));
		mocks.ble.transferBook.mockClear();

		await deviceReportsByte(byteAt(REV3, "nine"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("nine");
		expect(mocks.ble.transferBook).not.toHaveBeenCalled();
	});

	it("moves a device word that rev 2 deleted on to the word after it", async () => {
		await seed();
		await sendBook();
		await takeInRev2AndRev3OnLaterSyncs();

		await deviceReportsByte(byteAt(REV1, "four"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("five");
	});

	it("keeps the app's further position and sends it with rev 3", async () => {
		await seed();
		await sendBook();
		await takeInRev2AndRev3OnLaterSyncs();
		raw.prepare("UPDATE books SET word_position = ?").run(wordOf(REV3, "nine"));
		mocks.ble.writePosition.mockClear();

		await deviceReportsByte(byteAt(REV1, "three"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("nine");
		expect(mocks.ble.transferBook).toHaveBeenLastCalledWith(REV3, ID, expect.any(Function), TITLE);
		expect(mocks.ble.writePosition).toHaveBeenLastCalledWith(byteAt(REV3, "nine"));
	});

	it("maps a book taken in from rev 1 to rev 3 in one pull", async () => {
		await seed();
		await sendBook();
		expect(await intake(1, 3, REV3, [REV1_TO_2, REV2_TO_3])).toBe(true);

		await deviceReportsByte(byteAt(REV1, "eight"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("eight");
	});

	it("pushes no rev-3 offset to a device that still holds rev 1", async () => {
		await seed();
		await sendBook();
		await takeInRev2AndRev3OnLaterSyncs();
		await connect();
		mocks.ble.writePosition.mockClear();

		await act(() => ctx.pushPosition(ID, wordOf(REV3, "nine")));

		expect(mocks.ble.writePosition).not.toHaveBeenCalled();
	});

	it("sends the current text at the app's position when the device's offset cannot be mapped", async () => {
		await seed(1);
		await sendBook();
		await takeInRev2AndRev3OnLaterSyncs();
		raw.prepare("UPDATE device_book_revisions SET word_index = NULL").run();
		mocks.ble.transferBook.mockClear();

		await deviceReportsByte(byteAt(REV1, "nine"));

		expect((await getBook(ID))?.wordPosition).toBe(wordOf(REV3, "two"));
		expect(mocks.ble.transferBook).toHaveBeenCalledWith(REV3, ID, expect.any(Function), TITLE);
		expect(mocks.ble.writePosition).toHaveBeenLastCalledWith(byteAt(REV3, "two"));
		expect(mocks.warn).toHaveBeenCalledWith(
			"booksync",
			expect.stringContaining("cannot be mapped"),
		);
	});

	it("maps the device's offset onto another text of the same revision, keeps its further word and sends that text", async () => {
		await seed(1);
		await sendBook();
		const taken = await takeInBookRevision({
			bookId: ID,
			fromRev: 1,
			toRev: 1,
			content: REV2,
			chapters: null,
			linkRanges: null,
			tokenizerVersion: 1,
			maps: [REV1_TO_2],
			aligned: true,
		});
		expect(taken).toBe(true);
		mocks.ble.transferBook.mockClear();

		await deviceReportsByte(byteAt(REV1, "nine"));

		expect((await getBook(ID))?.wordPosition).toBe(wordOf(REV2, "nine"));
		expect(mocks.ble.transferBook).toHaveBeenCalledWith(REV2, ID, expect.any(Function), TITLE);
		expect(mocks.ble.writePosition).toHaveBeenLastCalledWith(byteAt(REV2, "nine"));
		expect(await getDeviceBookRevision(D1, ID)).toMatchObject({ contentRev: 1, maps: [] });
	});

	it("keeps each paired device on the revision it was sent", async () => {
		await seed();
		await sendBook();
		expect(await intake(1, 2, REV2, [REV1_TO_2])).toBe(true);
		disconnect();
		mocks.deviceId = D2;
		await sendBook();
		expect(await intake(2, 3, REV3, [REV2_TO_3])).toBe(true);
		disconnect();
		mocks.deviceId = D1;

		await deviceReportsByte(byteAt(REV1, "seven"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("seven");
		expect(await getDeviceBookRevision(D2, ID)).toMatchObject({ contentRev: 2, maps: [REV2_TO_3] });
	});

	it("records the revision of a book it finds on the device, so a later bump still maps", async () => {
		await seed();
		await deviceReportsByte(0);
		expect(await getDeviceBookRevision(D1, ID)).toMatchObject({ contentRev: 1 });
		await takeInRev2AndRev3OnLaterSyncs();

		await deviceReportsByte(byteAt(REV1, "eight"));

		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("eight");
	});

	it("holds the book's text while it goes to the device and while the device's offset is read", async () => {
		const heldDuring: boolean[] = [];
		mocks.ble.transferBook.mockImplementation(async () => {
			heldDuring.push(isBookTextHeld(ID));
			return { success: true };
		});
		mocks.ble.readPosition.mockImplementation(async () => {
			heldDuring.push(isBookTextHeld(ID));
			return { success: true, data: 0 };
		});
		await seed();
		await sendBook();
		await connect();
		await act(() => ctx.syncPosition());
		await takeInRev2AndRev3OnLaterSyncs();
		await act(() => ctx.syncPosition());

		expect(heldDuring).toEqual([true, true, true, true]);
		expect(isBookTextHeld(ID)).toBe(false);
	});

	it("reads no offset from a device with no record of its revision, sends the current text, and maps after the next bump", async () => {
		await seed(wordOf(REV1, "three"));
		expect(await intake(1, 2, REV2, [REV1_TO_2])).toBe(true);

		await deviceReportsByte(byteAt(REV1, "nine"));

		expect(mocks.ble.readPosition).not.toHaveBeenCalled();
		expect(wordAt(REV2, (await getBook(ID))?.wordPosition ?? -1)).toBe("three");
		expect(mocks.ble.transferBook).toHaveBeenCalledWith(REV2, ID, expect.any(Function), TITLE);
		expect(await getDeviceBookRevision(D1, ID)).toMatchObject({ contentRev: 2 });

		expect(await intake(2, 3, REV3, [REV2_TO_3])).toBe(true);
		await deviceReportsByte(byteAt(REV2, "eight"));
		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("eight");
	});

	it("stops re-sending a book whose transfer keeps failing and asks for it to be sent", async () => {
		await seed();
		await sendBook();
		await takeInRev2AndRev3OnLaterSyncs();
		mocks.ble.transferBook.mockClear();
		mocks.ble.transferBook.mockResolvedValue({ success: false });

		for (let i = 0; i < 5; i++) await deviceReportsByte(byteAt(REV1, "five"));

		expect(mocks.ble.transferBook).toHaveBeenCalledTimes(3);
		expect(ctx.error).toMatch(/Send the book to the device again/);
		expect(wordAt(REV3, (await getBook(ID))?.wordPosition ?? -1)).toBe("five");
		mocks.ble.transferBook.mockResolvedValue({ success: true });
	});
});
