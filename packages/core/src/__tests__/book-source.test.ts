import { describe, expect, it } from "vitest";
import { SyncBookSchema } from "../sync";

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
});
