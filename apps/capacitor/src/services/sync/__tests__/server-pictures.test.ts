import {
	bookPictureKey,
	glossaryPictureKey,
	PICTURE_DELTA_CAPABILITY,
	pictureFingerprint,
	type SyncBook,
	type SyncGlossaryEntry,
	type SyncPayload,
} from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearServerPictures,
	getServerPictures,
	localPictures,
	serverPicturesAfterPull,
	serverPicturesAfterPush,
	setServerPictures,
	withoutHeldPictures,
} from "../server-pictures";

const preferenceStore = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
	},
}));

const PNG_A = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
const PNG_B = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAAC";

const book = (overrides: Partial<SyncBook> = {}) =>
	({ bookId: "b1", title: "Book", updatedAt: 1, ...overrides }) as SyncBook;
const entry = (overrides: Partial<SyncGlossaryEntry> = {}) =>
	({ entryId: "g1", label: "Ash", updatedAt: 1, ...overrides }) as SyncGlossaryEntry;
const payload = (books: SyncBook[], glossaryEntries?: SyncGlossaryEntry[]) =>
	({ books, glossaryEntries }) as SyncPayload;

describe("localPictures", () => {
	it("names picked covers by revision and glossary pictures by fingerprint", () => {
		const pictures = localPictures(
			[
				{ id: "b1", customCoverUpdatedAt: 5, deleted: false },
				{ id: "b2", customCoverUpdatedAt: 0, deleted: false },
				{ id: "b3", customCoverUpdatedAt: 7, deleted: true },
			],
			[
				{ id: "g1", image: PNG_A },
				{ id: "g2", image: null },
			],
		);
		expect(pictures).toEqual(
			new Map([
				[bookPictureKey("b1"), "5"],
				[glossaryPictureKey("g1"), pictureFingerprint(PNG_A)],
			]),
		);
	});
});

describe("serverPicturesAfterPull", () => {
	const listed = new Map([
		[bookPictureKey("b1"), "5"],
		[glossaryPictureKey("g1"), pictureFingerprint(PNG_A)],
	]);

	it("takes what the server sent and, from a delta server, what it left out as held", () => {
		const held = serverPicturesAfterPull(listed, {
			books: [book(), book({ bookId: "b2", customCover: PNG_B, customCoverUpdatedAt: 9 })],
			glossaryEntries: [entry(), entry({ entryId: "g2", image: PNG_B })],
			serverCapabilities: [PICTURE_DELTA_CAPABILITY],
		});
		expect(held).toEqual(
			new Map([
				[bookPictureKey("b1"), "5"],
				[bookPictureKey("b2"), "9"],
				[glossaryPictureKey("g1"), pictureFingerprint(PNG_A)],
				[glossaryPictureKey("g2"), pictureFingerprint(PNG_B)],
			]),
		);
	});

	it("does not count a listed cover as held when the server says it has none", () => {
		const held = serverPicturesAfterPull(listed, {
			books: [book({ customCoverUpdatedAt: null })],
			serverCapabilities: [PICTURE_DELTA_CAPABILITY],
		});
		expect(held.has(bookPictureKey("b1"))).toBe(false);
	});

	it("reads a left-out picture from an older server as none", () => {
		const held = serverPicturesAfterPull(listed, {
			books: [book()],
			glossaryEntries: [entry({ image: null })],
			serverCapabilities: [],
		});
		expect(held.size).toBe(0);
	});

	it("records a reset cover at its revision", () => {
		const held = serverPicturesAfterPull(new Map(), {
			books: [book({ customCover: null, customCoverUpdatedAt: 4 })],
			serverCapabilities: [PICTURE_DELTA_CAPABILITY],
		});
		expect(held.get(bookPictureKey("b1"))).toBe("4");
	});
});

describe("withoutHeldPictures", () => {
	it("sends no picture the server holds unchanged, and every changed one", () => {
		const held = new Map([
			[bookPictureKey("b1"), "5"],
			[bookPictureKey("b2"), "5"],
			[glossaryPictureKey("g1"), pictureFingerprint(PNG_A)],
			[glossaryPictureKey("g2"), pictureFingerprint(PNG_A)],
		]);
		const sent = withoutHeldPictures(
			payload(
				[
					book({ customCover: PNG_A, customCoverUpdatedAt: 5 }),
					book({ bookId: "b2", customCover: PNG_B, customCoverUpdatedAt: 6 }),
				],
				[entry({ image: PNG_A }), entry({ entryId: "g2", image: PNG_B })],
			),
			held,
		);
		expect(sent.books[0]).not.toHaveProperty("customCover");
		expect(sent.books[0]).not.toHaveProperty("customCoverUpdatedAt");
		expect(sent.books[1]).toMatchObject({ customCover: PNG_B, customCoverUpdatedAt: 6 });
		expect(sent.glossaryEntries?.[0]).not.toHaveProperty("image");
		expect(sent.glossaryEntries?.[1]?.image).toBe(PNG_B);
	});

	it("sends a removal only for a picture the server holds", () => {
		const held = new Map([[glossaryPictureKey("g1"), pictureFingerprint(PNG_A)]]);
		const sent = withoutHeldPictures(
			payload([], [entry({ image: null }), entry({ entryId: "g2", image: null })]),
			held,
		);
		expect(sent.glossaryEntries?.[0]).toHaveProperty("image", null);
		expect(sent.glossaryEntries?.[1]).not.toHaveProperty("image");
	});
});

describe("serverPicturesAfterPush", () => {
	it("records what was sent, but not what the server turned away", () => {
		const held = serverPicturesAfterPush(
			new Map([[glossaryPictureKey("g3"), pictureFingerprint(PNG_A)]]),
			payload(
				[
					book({ customCover: PNG_A, customCoverUpdatedAt: 5 }),
					book({ bookId: "b2", customCover: PNG_B, customCoverUpdatedAt: 6 }),
				],
				[
					entry({ image: PNG_A }),
					entry({ entryId: "g2", image: PNG_B }),
					entry({ entryId: "g3", image: null }),
				],
			),
			{ bookIds: ["b2"], glossaryEntryIds: ["g2"] },
		);
		expect(held).toEqual(
			new Map([
				[bookPictureKey("b1"), "5"],
				[glossaryPictureKey("g1"), pictureFingerprint(PNG_A)],
			]),
		);
	});
});

describe("the record", () => {
	beforeEach(async () => {
		preferenceStore.clear();
		await clearServerPictures();
	});

	it("survives a restart and is cleared with the account", async () => {
		await setServerPictures(new Map([[bookPictureKey("b1"), "5"]]));
		expect(JSON.parse(preferenceStore.get("sync_server_pictures") ?? "{}")).toEqual({
			"b:b1": "5",
		});
		await clearServerPictures();
		expect(await getServerPictures()).toEqual(new Map());
	});

	it("starts over from an unreadable value", async () => {
		preferenceStore.set("sync_server_pictures", "not json");
		expect(await getServerPictures()).toEqual(new Map());
	});
});
