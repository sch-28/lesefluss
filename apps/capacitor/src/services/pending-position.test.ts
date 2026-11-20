import { beforeEach, describe, expect, it } from "vitest";
import {
	carryPendingPosition,
	clearOwnPendingPosition,
	type PendingPosition,
	pendingPositionKey,
	readPendingPosition,
	recoverPendingWord,
	shiftPendingStamps,
	writePendingPosition,
} from "./pending-position";

const BOOK = "book-1";

describe("recoverPendingWord (resume reconcile)", () => {
	const pending = (word: number, at: number): PendingPosition => ({ word, at, rev: 1 });

	it("recovers a pending word that is newer than the DB row and points elsewhere", () => {
		expect(recoverPendingWord(100, 1000, 1, pending(500, 2000))).toBe(500);
	});

	it("keeps the seeded word when the pending entry is older (committed save wins)", () => {
		expect(recoverPendingWord(500, 2000, 1, pending(100, 1000))).toBeNull();
	});

	it("requires the pending entry to be STRICTLY newer (equal timestamp keeps seed)", () => {
		expect(recoverPendingWord(500, 2000, 1, pending(100, 2000))).toBeNull();
	});

	it("ignores a pending entry that just mirrors the seed (no clobber-back)", () => {
		expect(recoverPendingWord(500, 1000, 1, pending(500, 9999))).toBeNull();
	});

	it("never applies an entry counted in another revision's words", () => {
		expect(recoverPendingWord(100, 1000, 2, pending(500, 2000))).toBeNull();
	});

	it("keeps the seeded word when there is no pending entry", () => {
		expect(recoverPendingWord(500, 1000, 1, null)).toBeNull();
	});
});

describe("teardown safety net round-trip", () => {
	beforeEach(() => localStorage.clear());

	it("recovers a position that a skipped teardown mirrored to the durable fallback", () => {
		// Simulate: DB row is stale (resumed at 100, lastRead older). A back-nav
		// teardown skipped the DB save but mirrored the moved position (500) to the
		// fallback. Next open must restore 500, not 100.
		writePendingPosition(BOOK, 500, 2000, 1);
		const pending = readPendingPosition(BOOK);
		expect(recoverPendingWord(100, 1000, 1, pending)).toBe(500);
	});

	it("does not resurrect a stale fallback once the DB has caught up", () => {
		writePendingPosition(BOOK, 500, 2000, 1);
		const pending = readPendingPosition(BOOK);
		// DB committed 500 at a later time -> seed already at 500, fallback ignored.
		expect(recoverPendingWord(500, 3000, 1, pending)).toBeNull();
	});
});

describe("clearOwnPendingPosition", () => {
	beforeEach(() => localStorage.clear());

	it("leaves a later write's entry when an earlier write settles", () => {
		writePendingPosition(BOOK, 100, 1000, 1);
		writePendingPosition(BOOK, 200, 2000, 1);

		clearOwnPendingPosition(BOOK, { word: 100, at: 1000, rev: 1 });

		expect(readPendingPosition(BOOK)).toEqual({ word: 200, at: 2000, rev: 1 });
	});

	it("clears its own entry", () => {
		writePendingPosition(BOOK, 200, 2000, 1);

		clearOwnPendingPosition(BOOK, { word: 200, at: 2000, rev: 1 });

		expect(readPendingPosition(BOOK)).toBeNull();
	});
});

describe("pending entries across a revision intake", () => {
	beforeEach(() => localStorage.clear());
	const plusTen = (word: number) => word + 10;

	it("carries an entry of the old text onto the new one", () => {
		writePendingPosition(BOOK, 500, 2000, 1);
		carryPendingPosition(BOOK, 1, 3, plusTen);
		expect(readPendingPosition(BOOK)).toEqual({ word: 510, at: 2000, rev: 3 });
	});

	it("drops an entry of a revision the intake did not start from", () => {
		writePendingPosition(BOOK, 500, 2000, 2);
		carryPendingPosition(BOOK, 1, 3, plusTen);
		expect(readPendingPosition(BOOK)).toBeNull();
	});

	it("leaves an entry already counted in the new text", () => {
		writePendingPosition(BOOK, 500, 2000, 3);
		carryPendingPosition(BOOK, 1, 3, plusTen);
		expect(readPendingPosition(BOOK)).toEqual({ word: 500, at: 2000, rev: 3 });
	});

	it("carries an entry onto another text of the same revision", () => {
		writePendingPosition(BOOK, 500, 2000, 2);
		carryPendingPosition(BOOK, 2, 2, plusTen);
		expect(readPendingPosition(BOOK)).toEqual({ word: 510, at: 2000, rev: 2 });
	});

	it("reads an entry from before revisions as one of the first text", () => {
		localStorage.setItem(pendingPositionKey(BOOK), JSON.stringify({ word: 5, at: 9 }));
		expect(readPendingPosition(BOOK)).toEqual({ word: 5, at: 9, rev: 1 });
	});
});

describe("the position revision of a pending entry", () => {
	beforeEach(() => localStorage.clear());

	it("is kept from the moment of reading", () => {
		writePendingPosition(BOOK, 200, 2000, 1, 5000);
		expect(readPendingPosition(BOOK)).toEqual({ word: 200, at: 2000, rev: 1, stamp: 5000 });
	});

	it("is absent from an entry written before it existed", () => {
		localStorage.setItem(pendingPositionKey(BOOK), JSON.stringify({ word: 200, at: 2000, rev: 1 }));
		expect(readPendingPosition(BOOK)).toEqual({ word: 200, at: 2000, rev: 1 });
	});

	it("survives carrying the entry onto a new text", () => {
		writePendingPosition(BOOK, 200, 2000, 1, 5000);
		carryPendingPosition(BOOK, 1, 2, (word) => word + 10);
		expect(readPendingPosition(BOOK)).toEqual({ word: 210, at: 2000, rev: 2, stamp: 5000 });
	});

	it("moves back with a clock found running ahead, never below 0", () => {
		writePendingPosition(BOOK, 200, 2000, 1, 5000);
		writePendingPosition("book-2", 300, 2000, 1, 100);
		writePendingPosition("book-3", 400, 2000, 1);
		localStorage.setItem("other", "x");

		shiftPendingStamps(-1000);

		expect(readPendingPosition(BOOK)?.stamp).toBe(4000);
		expect(readPendingPosition("book-2")?.stamp).toBe(0);
		expect(readPendingPosition("book-3")).toEqual({ word: 400, at: 2000, rev: 1 });
		expect(localStorage.getItem("other")).toBe("x");
	});
});
