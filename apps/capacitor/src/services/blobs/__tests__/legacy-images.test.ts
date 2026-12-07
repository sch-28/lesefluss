// @vitest-environment node
import { createHash } from "node:crypto";
import { wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import type { BlobBackend } from "..";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("@capacitor/core", () => ({
	Capacitor: {
		isNativePlatform: () => true,
		getPlatform: () => "web",
		convertFileSrc: (uri: string) => uri,
	},
}));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));

const stored = vi.hoisted(() => new Map<string, ArrayBuffer>());
const faults = vi.hoisted(() => ({ corruptWrites: 0 }));
const memory: BlobBackend = {
	has: async (name) => stored.has(name),
	write: async (name, bytes) => {
		if (faults.corruptWrites > 0) {
			faults.corruptWrites--;
			stored.set(name, new Uint8Array([0]).buffer);
			return;
		}
		stored.set(name, bytes);
	},
	read: async (name) => {
		const bytes = stored.get(name);
		if (!bytes) throw new Error(`${name} missing`);
		return bytes;
	},
	remove: async (name) => {
		stored.delete(name);
	},
	list: async () => [...stored.keys()].map((name) => ({ name, modifiedAt: 0 })),
};

const { moveLegacyImages } = await import("../legacy-images");
const { bookImageDataUrl, createBookImageLoader } = await import("..");
const { addBookImages, addBookWithContent, getBookContent, getBookImages } = await import(
	"../../db/queries/books"
);
const { patchCachedAnchors } = await import("../../book-import/store-images");
const { queryClient } = await import("../../query-client");
const { bookKeys } = await import("../../db/hooks/query-keys");

const CONTENT = "# One\n\nA map here.\n\nA plate there.\n\nThe end.";
const MAP = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const PLATE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const dataUrl = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;

function book(id: string) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "epub",
		size: CONTENT.length,
		isActive: false,
		addedAt: 1,
		updatedAt: 100,
		metadataUpdatedAt: 1,
		wordPosition: wordPos(3),
	};
}

/** A book from before the blob store: its images in `book_images`, its anchors by archive path. */
async function legacyBook(id: string, plate: Buffer = PLATE) {
	await addBookWithContent(book(id), CONTENT, null, null, null, [
		{ key: "/i/map.png", alt: "map", startByte: 8 },
		{ key: "/i/plate.png", alt: "plate", startByte: 20 },
	]);
	await addBookImages(id, [
		{
			key: "/i/map.png",
			mime: "image/png",
			dataUrl: dataUrl(MAP),
			width: 4,
			height: 2,
			isLineArt: true,
		},
		{
			key: "/i/plate.png",
			mime: "image/png",
			dataUrl: dataUrl(plate),
			width: 8,
			height: 6,
			isLineArt: false,
		},
	]);
}

const count = (sql: string) => (raw.prepare(sql).get() as { n: number }).n;
const anchorKeys = async (id: string) =>
	JSON.parse((await getBookContent(id))?.imageAnchors ?? "[]").map((a: { key: string }) => a.key);
const noPause = async () => {};

beforeEach(() => {
	stored.clear();
	faults.corruptWrites = 0;
	raw.exec(
		"DELETE FROM book_blobs; DELETE FROM book_images; DELETE FROM book_content; DELETE FROM books;",
	);
});

describe("moving legacy book images into the blob store", () => {
	it("moves every figure, keeps its place, size and line-art flag, and holds shared bytes once", async () => {
		await legacyBook("b1b1b1b1");
		await legacyBook("b2b2b2b2");
		const before = await getBookContent("b1b1b1b1");

		expect(await moveLegacyImages(memory, { pause: noPause })).toEqual({
			books: 2,
			images: 4,
			failed: 0,
		});

		expect(count("SELECT count(*) AS n FROM book_images")).toBe(0);
		expect([...stored.keys()].sort()).toEqual([sha(MAP), sha(PLATE)].sort());
		expect(await anchorKeys("b1b1b1b1")).toEqual([sha(MAP), sha(PLATE)]);
		const after = await getBookContent("b1b1b1b1");
		expect(JSON.parse(after?.imageAnchors ?? "[]").map((a: { word: number }) => a.word)).toEqual(
			JSON.parse(before?.imageAnchors ?? "[]").map((a: { word: number }) => a.word),
		);
		expect(after?.content).toBe(CONTENT);
		expect(
			raw
				.prepare("SELECT word_position AS p, updated_at AS u FROM books WHERE id = 'b1b1b1b1'")
				.get(),
		).toEqual({
			p: 3,
			u: 100,
		});
		expect(await getBookImages("b1b1b1b1")).toEqual([
			{
				bookId: "b1b1b1b1",
				key: sha(MAP),
				mime: "image/png",
				width: 4,
				height: 2,
				isLineArt: true,
			},
			{
				bookId: "b1b1b1b1",
				key: sha(PLATE),
				mime: "image/png",
				width: 8,
				height: 6,
				isLineArt: false,
			},
		]);
		expect(await bookImageDataUrl("b1b1b1b1", sha(MAP), memory)).toBe(dataUrl(MAP));
		expect(await moveLegacyImages(memory, { pause: noPause })).toEqual({
			books: 0,
			images: 0,
			failed: 0,
		});
	});

	it("finishes after being cut off between images, with nothing lost or held twice", async () => {
		await legacyBook("c1c1c1c1");
		await legacyBook("c2c2c2c2", MAP);
		for (let stopAfter = 1; stopAfter <= 4; stopAfter++) {
			const stop = new AbortController();
			let paused = 0;
			await moveLegacyImages(memory, {
				signal: stop.signal,
				pause: async () => {
					if (++paused > stopAfter) stop.abort();
				},
			});
			for (const id of ["c1c1c1c1", "c2c2c2c2"]) {
				for (const key of await anchorKeys(id))
					expect(
						await bookImageDataUrl(id, key, memory),
						`${id} ${key} after ${stopAfter}`,
					).toMatch(/^data:image\/png;base64,/);
			}
		}
		await moveLegacyImages(memory, { pause: noPause });

		expect(count("SELECT count(*) AS n FROM book_images")).toBe(0);
		expect(count("SELECT count(*) AS n FROM book_blobs")).toBe(3);
		expect([...stored.keys()].sort()).toEqual([sha(MAP), sha(PLATE)].sort());
		expect(await anchorKeys("c2c2c2c2")).toEqual([sha(MAP), sha(MAP)]);
	});

	it("keeps the rows when a copy does not verify, and moves them on the next run", async () => {
		await legacyBook("b1b1b1b1");
		faults.corruptWrites = 1;
		expect(await moveLegacyImages(memory, { pause: noPause })).toEqual({
			books: 0,
			images: 0,
			failed: 1,
		});
		expect(count("SELECT count(*) AS n FROM book_images")).toBe(2);
		expect(await anchorKeys("b1b1b1b1")).toEqual(["/i/map.png", "/i/plate.png"]);
		expect(await bookImageDataUrl("b1b1b1b1", "/i/map.png", memory)).toBe(dataUrl(MAP));

		expect(await moveLegacyImages(memory, { pause: noPause })).toMatchObject({
			images: 2,
			failed: 0,
		});
		expect(await bookImageDataUrl("b1b1b1b1", sha(MAP), memory)).toBe(dataUrl(MAP));
	});

	it("rewrites a damaged blob already in the store instead of trusting it", async () => {
		await legacyBook("b1b1b1b1");
		stored.set(sha(MAP), new Uint8Array([7]).buffer);
		await moveLegacyImages(memory, { pause: noPause });
		expect(await bookImageDataUrl("b1b1b1b1", sha(MAP), memory)).toBe(dataUrl(MAP));
	});

	it("still answers a reader opened before the move by the old keys", async () => {
		await legacyBook("b1b1b1b1");
		const loader = createBookImageLoader("b1b1b1b1", memory);
		queryClient.setQueryData(bookKeys.content("b1b1b1b1"), await getBookContent("b1b1b1b1"));
		await moveLegacyImages(memory, { pause: noPause });

		expect(await loader.load("/i/plate.png")).toMatch(/^blob:/);
		expect(await bookImageDataUrl("b1b1b1b1", "/i/map.png", memory)).toBe(dataUrl(MAP));
		const cached = queryClient.getQueryData<{ imageAnchors: string }>(bookKeys.content("b1b1b1b1"));
		expect(JSON.parse(cached?.imageAnchors ?? "[]").map((a: { key: string }) => a.key)).toEqual([
			sha(MAP),
			sha(PLATE),
		]);
		loader.release();
		patchCachedAnchors("b1b1b1b1", "[]");
		queryClient.clear();
	});

	it("leaves a book-format book and a deleted book alone", async () => {
		await legacyBook("b1b1b1b1");
		await legacyBook("b2b2b2b2");
		raw.exec("UPDATE book_content SET markup = '{}' WHERE book_id = 'b1b1b1b1'");
		raw.exec("UPDATE books SET deleted = 1 WHERE id = 'b2b2b2b2'");
		expect(await moveLegacyImages(memory, { pause: noPause })).toEqual({
			books: 0,
			images: 0,
			failed: 0,
		});
		expect(count("SELECT count(*) AS n FROM book_images")).toBe(4);
		expect(stored.size).toBe(0);
	});
});
