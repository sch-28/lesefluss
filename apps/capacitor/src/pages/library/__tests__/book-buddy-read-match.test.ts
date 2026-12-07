import type { BuddyReadSummary } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ data: [] as Partial<BuddyReadSummary>[] }));

vi.mock("@/services/social/buddy-reads", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/social/buddy-reads")>()),
	useBuddyReads: () => reads,
}));

const { useBookBuddyRead } = await import("../book-buddy-read");

const read = (over: Partial<BuddyReadSummary>): Partial<BuddyReadSummary> => ({
	id: "r1",
	originKey: "origin-of-host",
	myBookId: "host0001",
	status: "in_progress",
	...over,
});

describe("useBookBuddyRead (LESE-268.4)", () => {
	beforeEach(() => {
		reads.data = [];
	});

	it("finds the read of a same-file page book by its linked book, though its origin differs", () => {
		reads.data = [read({ id: "same-file", myBookId: "mine0001" })];
		expect(useBookBuddyRead({ id: "mine0001", originKey: "my-own-origin" }, true)?.id).toBe(
			"same-file",
		);
	});

	it("matches no read whose origin and linked book are both another book's", () => {
		reads.data = [read({})];
		expect(useBookBuddyRead({ id: "mine0001", originKey: "my-own-origin" }, true)).toBeNull();
	});

	it("still matches a copy by its origin", () => {
		reads.data = [read({ id: "copy", myBookId: "other001" })];
		expect(useBookBuddyRead({ id: "mine0001", originKey: "origin-of-host" }, true)?.id).toBe(
			"copy",
		);
	});
});
