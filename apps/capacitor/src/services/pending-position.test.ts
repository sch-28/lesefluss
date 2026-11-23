import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSameTextRevisions, recordSameTextRevision } from "./db/same-text-revisions";

const mirror = vi.hoisted(() => ({
	entries: {} as Record<string, unknown>,
	mirrorPosition: vi.fn(),
	clearMirroredPosition: vi.fn(),
}));
vi.mock("./position-mirror", () => ({
	mirrorPosition: mirror.mirrorPosition,
	clearMirroredPosition: mirror.clearMirroredPosition,
	readMirroredPositions: async () => mirror.entries,
}));

import {
	carryPendingPosition,
	clearOwnPendingPosition,
	type PendingPosition,
	pendingPositionKey,
	readPendingPosition,
	recoverPendingWord,
	restoreMirroredPositions,
	shiftPendingStamps,
	writePendingPosition,
} from "./pending-position";

const BOOK = "book-1";

const WORDS = 1000;
const row = (at: number) => ({ lastRead: at, updatedAt: at });

describe("recoverPendingWord (resume reconcile)", () => {
	const pending = (word: number, at: number): PendingPosition => ({ word, at, rev: 1 });

	it("recovers a pending word that is newer than the DB row and points elsewhere", () => {
		expect(recoverPendingWord(100, row(1000), 1, WORDS, pending(500, 2000))).toBe(500);
	});

	it("keeps the seeded word when the pending entry is older (committed save wins)", () => {
		expect(recoverPendingWord(500, row(2000), 1, WORDS, pending(100, 1000))).toBeNull();
	});

	it("requires the pending entry to be STRICTLY newer (equal timestamp keeps seed)", () => {
		expect(recoverPendingWord(500, row(2000), 1, WORDS, pending(100, 2000))).toBeNull();
	});

	it("ignores a pending entry that just mirrors the seed (no clobber-back)", () => {
		expect(recoverPendingWord(500, row(1000), 1, WORDS, pending(500, 9999))).toBeNull();
	});

	it("never applies an entry counted in another revision's words", () => {
		expect(recoverPendingWord(100, row(1000), 2, WORDS, pending(500, 2000))).toBeNull();
	});

	it("keeps the seeded word when there is no pending entry", () => {
		expect(recoverPendingWord(500, row(1000), 1, WORDS, null)).toBeNull();
	});
});

describe("L11c: a pending word with a position revision", () => {
	const abandoned: PendingPosition = { word: 620, at: 2000, rev: 1, stamp: 7000 };

	it("L11c: is recovered after a lastRead-only write moved the row's lastRead past it", () => {
		const backfilled = { lastRead: 9000, updatedAt: 5000 };
		expect(recoverPendingWord(500, backfilled, 1, WORDS, abandoned)).toBe(620);
	});

	it("L11c: is never recovered over a stored position of its revision or later, whatever lastRead says", () => {
		expect(
			recoverPendingWord(500, { lastRead: 1000, updatedAt: 7000 }, 1, WORDS, abandoned),
		).toBeNull();
		expect(
			recoverPendingWord(500, { lastRead: 1000, updatedAt: 8000 }, 1, WORDS, abandoned),
		).toBeNull();
	});
});

describe("a corrupt stored position", () => {
	beforeEach(() => localStorage.clear());

	it("past the book's last word leaves the row's word, never word 0", () => {
		expect(
			recoverPendingWord(400, row(1000), 1, WORDS, { word: WORDS, at: 2000, rev: 1 }),
		).toBeNull();
	});

	it("is still taken while the row's word count is not known yet", () => {
		expect(recoverPendingWord(400, row(1000), 1, 0, { word: 5000, at: 2000, rev: 1 })).toBe(5000);
	});

	it.each([
		["unparseable", "{word: 5"],
		["a fractional word", JSON.stringify({ word: 1.5, at: 2000, rev: 1 })],
		["a negative word", JSON.stringify({ word: -1, at: 2000, rev: 1 })],
		["no time", JSON.stringify({ word: 5, rev: 1 })],
	])("%s is no entry, so the row's word stays", (_, raw) => {
		localStorage.setItem(pendingPositionKey(BOOK), raw);
		expect(recoverPendingWord(400, row(1000), 1, WORDS, readPendingPosition(BOOK))).toBeNull();
	});
});

describe("the native mirror", () => {
	beforeEach(() => {
		localStorage.clear();
		mirror.entries = {};
		vi.clearAllMocks();
	});

	it("gets every entry written here, and loses it with the entry", () => {
		writePendingPosition(BOOK, 500, 2000, 1, 3000);
		expect(mirror.mirrorPosition).toHaveBeenCalledWith(BOOK, {
			word: 500,
			at: 2000,
			rev: 1,
			stamp: 3000,
		});
		clearOwnPendingPosition(BOOK, { word: 500, at: 2000, rev: 1 });
		expect(mirror.clearMirroredPosition).toHaveBeenCalledWith(BOOK, 2000);
	});

	it("keeps a copy read after the write that settled", () => {
		writePendingPosition(BOOK, 500, 2000, 1);
		writePendingPosition(BOOK, 600, 2500, 1);
		clearOwnPendingPosition(BOOK, { word: 500, at: 2000, rev: 1 });
		expect(mirror.clearMirroredPosition).toHaveBeenCalledWith(BOOK, 2000);
		expect(readPendingPosition(BOOK)?.word).toBe(600);
	});

	it("restores a copy newer than the entry here, for the reader's check against the row", async () => {
		writePendingPosition(BOOK, 500, 2000, 1);
		mirror.entries = {
			[BOOK]: { word: 620, at: 2600, rev: 1 },
			"book-2": { word: 40, at: 10, rev: 2 },
		};
		vi.clearAllMocks();
		await restoreMirroredPositions();
		expect(readPendingPosition(BOOK)).toEqual({ word: 620, at: 2600, rev: 1 });
		expect(readPendingPosition("book-2")).toEqual({ word: 40, at: 10, rev: 2 });
		expect(recoverPendingWord(500, row(2000), 1, WORDS, readPendingPosition(BOOK))).toBe(620);
		expect(mirror.mirrorPosition).not.toHaveBeenCalled();
	});

	it("leaves a newer entry here, and skips a corrupt copy", async () => {
		writePendingPosition(BOOK, 500, 2000, 1);
		mirror.entries = { [BOOK]: { word: 620, at: 1500, rev: 1 }, "book-2": { word: "x", at: 10 } };
		await restoreMirroredPositions();
		expect(readPendingPosition(BOOK)?.word).toBe(500);
		expect(readPendingPosition("book-2")).toBeNull();
	});

	it("is no source on its own: a copy older than the row is never taken", async () => {
		mirror.entries = { [BOOK]: { word: 620, at: 1500, rev: 1 } };
		await restoreMirroredPositions();
		expect(recoverPendingWord(500, row(2000), 1, WORDS, readPendingPosition(BOOK))).toBeNull();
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
		expect(recoverPendingWord(100, row(1000), 1, WORDS, pending)).toBe(500);
	});

	it("does not resurrect a stale fallback once the DB has caught up", () => {
		writePendingPosition(BOOK, 500, 2000, 1);
		const pending = readPendingPosition(BOOK);
		// DB committed 500 at a later time -> seed already at 500, fallback ignored.
		expect(recoverPendingWord(500, row(3000), 1, WORDS, pending)).toBeNull();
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

	it("names the identity revision a reader that has not seen it yet still counts the words of", () => {
		recordSameTextRevision(BOOK, 1, 2);
		try {
			writePendingPosition(BOOK, 500, 2000, 1);
			// After a restart the step is gone; the entry still matches the row at revision 2.
			forgetSameTextRevisions(BOOK);
			expect(readPendingPosition(BOOK)).toEqual({ word: 500, at: 2000, rev: 2 });
			expect(recoverPendingWord(30, row(1000), 2, 0, readPendingPosition(BOOK))).toBe(500);
		} finally {
			forgetSameTextRevisions(BOOK);
		}
	});

	it("clears its own entry written before an identity revision it had not seen", () => {
		recordSameTextRevision(BOOK, 1, 2);
		try {
			writePendingPosition(BOOK, 500, 2000, 1);
			clearOwnPendingPosition(BOOK, { word: 500, at: 2000, rev: 1 });
			expect(readPendingPosition(BOOK)).toBeNull();
		} finally {
			forgetSameTextRevisions(BOOK);
		}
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
