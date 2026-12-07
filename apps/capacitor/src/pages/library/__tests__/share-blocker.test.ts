import { MAX_SYNCED_CONTENT_BYTES } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import {
	buddyReadBlockerFor,
	PAGE_FILE_NOT_SYNCED_NOTE,
	pageBuddyReadNote,
	shareBlockerFor,
} from "../book-buddy-read";

const book = { id: "aaaaaaaa", seriesId: null, size: 10, deleted: false };
const refused = new Set(["aaaaaaaa"]);

describe("shareBlockerFor", () => {
	it("calls a book refused for storage quota_full, not not_synced", () => {
		expect(shareBlockerFor(book, new Set(), refused)).toBe("quota_full");
	});

	it("says so even while the server's content list is still loading", () => {
		expect(shareBlockerFor(book, undefined, refused)).toBe("quota_full");
	});

	it("keeps local_only for a book too large to ever sync", () => {
		expect(
			shareBlockerFor({ ...book, size: MAX_SYNCED_CONTENT_BYTES + 1 }, new Set(), refused),
		).toBe("local_only");
	});

	it("is not_synced for a book merely waiting for its upload", () => {
		expect(shareBlockerFor(book, new Set())).toBe("not_synced");
	});

	it("is null once the server holds the book's content", () => {
		expect(shareBlockerFor(book, new Set(["aaaaaaaa"]))).toBeNull();
	});
});

describe("LESE-268.4: a page book's buddy read", () => {
	const SHA = "a".repeat(64);
	const comic = { ...book, positionUnit: "page" as const, sourceSha256: SHA, isCopy: false };

	it("is never blocked by text that a page book does not have", () => {
		expect(buddyReadBlockerFor(comic, new Set())).toBeNull();
		expect(buddyReadBlockerFor(comic, undefined)).toBeNull();
		expect(
			buddyReadBlockerFor({ ...comic, size: MAX_SYNCED_CONTENT_BYTES + 1 }, new Set()),
		).toBeNull();
		expect(buddyReadBlockerFor({ ...book, positionUnit: "word" as const }, new Set())).toBe(
			"not_synced",
		);
	});

	it("notes that only friends with the file can join while its file is not synced", () => {
		expect(pageBuddyReadNote(comic, new Set())).toBe(PAGE_FILE_NOT_SYNCED_NOTE);
		expect(pageBuddyReadNote(comic, new Set([SHA]))).toBeNull();
		expect(pageBuddyReadNote(comic, undefined)).toBeNull();
		expect(pageBuddyReadNote({ ...comic, isCopy: true }, new Set())).toBeNull();
		expect(pageBuddyReadNote({ ...comic, positionUnit: "word" as const }, new Set())).toBeNull();
	});
});
