import { describe, expect, it } from "vitest";
import { SyncBookSchema, SyncCollectionSchema } from "../sync";

const book = {
	bookId: "deadbeef",
	title: "T",
	author: null,
	fileSize: 10,
	wordCount: 100,
	wordPosition: 0,
	deleted: false,
	updatedAt: 1_000_000,
};

describe("a book's storage source on the wire", () => {
	it("is optional, and a connection id plus a path inside it is accepted", () => {
		expect(SyncBookSchema.safeParse(book).success).toBe(true);
		expect(
			SyncBookSchema.safeParse({
				...book,
				sourceConnectorId: "0a1b2c3d",
				sourcePath: "marvel/a.cbz",
			}).success,
		).toBe(true);
		expect(
			SyncBookSchema.safeParse({ ...book, sourceConnectorId: null, sourcePath: null }).success,
		).toBe(true);
	});

	it("never carries an address, which could hold a key, or a connection id that is not one", () => {
		for (const sourcePath of [
			"https://bucket.s3.example.com/a.cbz?X-Amz-Signature=abc",
			"s3://b/a.cbz",
		]) {
			expect(SyncBookSchema.safeParse({ ...book, sourcePath }).success, sourcePath).toBe(false);
		}
		expect(
			SyncBookSchema.safeParse({ ...book, sourceConnectorId: "https://komga.example" }).success,
		).toBe(false);
	});

	it("carries a place revision, a cleared pair included, but never a negative or fractional one", () => {
		expect(
			SyncBookSchema.safeParse({
				...book,
				sourceConnectorId: null,
				sourcePath: null,
				placeUpdatedAt: 1_700_000_000_000,
			}).success,
		).toBe(true);
		for (const placeUpdatedAt of [-1, 1.5, "1"]) {
			expect(SyncBookSchema.safeParse({ ...book, placeUpdatedAt }).success).toBe(false);
		}
	});
});

describe("a watched folder on the wire (LESE-270.6)", () => {
	const collection = {
		collectionId: "c1",
		name: "part-7",
		sortOrder: 0,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
	};

	it("is optional, and a connection id, a folder path and the watch are accepted", () => {
		expect(SyncCollectionSchema.safeParse(collection).success).toBe(true);
		expect(
			SyncCollectionSchema.safeParse({
				...collection,
				sourceConnectorId: "0a1b2c3d",
				sourcePath: "comics/part-7/",
				watched: true,
			}).success,
		).toBe(true);
	});

	it("never carries an address or a connection id that is not one", () => {
		for (const sourcePath of ["https://k:s@s3.example.com/b/part-7/", "s3://b/part-7/"]) {
			expect(
				SyncCollectionSchema.safeParse({ ...collection, sourceConnectorId: "0a1b2c3d", sourcePath })
					.success,
				sourcePath,
			).toBe(false);
		}
		expect(
			SyncCollectionSchema.safeParse({ ...collection, sourceConnectorId: "https://komga.example" })
				.success,
		).toBe(false);
	});
});
