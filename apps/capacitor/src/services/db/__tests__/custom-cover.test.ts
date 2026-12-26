// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { applyBookMerge, getBookCovers } = await import("../queries/books");
const { getBookDisplayCover, setBookCustomCover } = await import("../queries/covers");

const PICKED = "data:image/webp;base64,UElDSw==";
const FILE = "data:image/webp;base64,RklMRQ==";

const stored = () =>
	raw.prepare("SELECT custom_cover, custom_cover_updated_at FROM books WHERE id = 'b1'").get() as {
		custom_cover: string | null;
		custom_cover_updated_at: number;
	};

function insert(fileCover: string | null) {
	raw.exec("DELETE FROM book_content; DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at)
			 VALUES ('b1', 'Book', 'epub', 10, 0, 0, 0, 500, 0, 1000, 1000)`,
		)
		.run();
	if (fileCover) {
		raw
			.prepare("INSERT INTO book_content (book_id, content, cover_image) VALUES ('b1', 'x', ?)")
			.run(fileCover);
	}
}

describe("a picked book cover", () => {
	beforeEach(() => insert(FILE));

	it("wins over the file's cover, and a reset shows the file's again", async () => {
		await setBookCustomCover("b1", PICKED, 2000);
		expect(await getBookDisplayCover("b1")).toBe(PICKED);
		expect((await getBookCovers()).get("b1")).toBe(PICKED);

		await setBookCustomCover("b1", null, 2000);
		expect(await getBookDisplayCover("b1")).toBe(FILE);
		expect((await getBookCovers()).get("b1")).toBe(FILE);
	});

	it("shows on a book without stored content", async () => {
		insert(null);
		await setBookCustomCover("b1", PICKED, 2000);
		expect(await getBookDisplayCover("b1")).toBe(PICKED);
		expect((await getBookCovers()).get("b1")).toBe(PICKED);
	});

	it("stamps every pick strictly above the last, even with a stale clock", async () => {
		await setBookCustomCover("b1", PICKED, 2000);
		await setBookCustomCover("b1", null, 1500);
		expect(stored()).toEqual({ custom_cover: null, custom_cover_updated_at: 2001 });
	});

	it("takes a pulled cover only when its stamp is newer", async () => {
		await setBookCustomCover("b1", PICKED, 2000);

		await applyBookMerge("b1", { customCover: null, customCoverUpdatedAt: 1999 }, 3000);
		expect(stored().custom_cover).toBe(PICKED);

		await applyBookMerge("b1", { customCover: null, customCoverUpdatedAt: 2500 }, 3000);
		expect(stored()).toEqual({ custom_cover: null, custom_cover_updated_at: 2500 });
	});
});
