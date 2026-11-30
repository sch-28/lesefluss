import { describe, expect, it } from "vitest";
import {
	CollectionReadBodySchema,
	type CollectionReadEntryState,
	CollectionReadStartBodySchema,
	collectionReadTrack,
	currentPlace,
} from "../collection-read";
import { COLLECTION_SHARE_ENTRIES_MAX } from "../collection-share";

const ID = "3f0c1a52-6f0e-4d0c-9d43-0d6f1c5a2b10";

function steps(mine: string, theirs: string) {
	const state: Record<string, CollectionReadEntryState> = {
		f: "finished",
		r: "reading",
		u: "unread",
		"-": "missing",
	};
	return [...mine].map((m, i) => ({
		mine: state[m] as CollectionReadEntryState,
		theirs: state[theirs[i] as string] as CollectionReadEntryState,
	}));
}

describe("currentPlace", () => {
	it("is the furthest place being read", () => {
		expect(currentPlace(["finished", "reading", "unread", "reading", "unread"])).toBe(3);
	});

	it("is the first unread place after the furthest finished one", () => {
		expect(currentPlace(["unread", "finished", "missing", "unread", "unread"])).toBe(3);
	});

	it("is nothing when the rest is finished or missing", () => {
		expect(currentPlace(["finished", "missing"])).toBeNull();
		expect(currentPlace([])).toBeNull();
	});
});

describe("collectionReadTrack", () => {
	it("offers the place after the furthest one both finished", () => {
		const track = collectionReadTrack(steps("ffruu", "ffuuu"));
		expect(track).toEqual({ mine: 2, theirs: 2, lastShared: 1, next: 2, skipped: [] });
	});

	it("leaves the faster reader where they are: next stays behind them", () => {
		const track = collectionReadTrack(steps("ffffr", "fruuu"));
		expect(track.mine).toBe(4);
		expect(track.theirs).toBe(1);
		expect(track.lastShared).toBe(0);
		expect(track.next).toBe(1);
	});

	it("skips a place neither has and names it", () => {
		const track = collectionReadTrack(steps("f-u-u", "f-u-u"));
		expect(track.next).toBe(2);
		expect(track.skipped).toEqual([1, 3]);
	});

	it("keeps a place only one of them has as the next one", () => {
		expect(collectionReadTrack(steps("f-u", "fuu")).next).toBe(1);
		expect(collectionReadTrack(steps("fuu", "f-u")).next).toBe(1);
	});

	it("starts at the first place either has when nothing is finished by both", () => {
		expect(collectionReadTrack(steps("-uu", "-uu"))).toMatchObject({
			lastShared: null,
			next: 1,
			skipped: [0],
		});
	});

	it("has no next place at the end of the list", () => {
		expect(collectionReadTrack(steps("ff-", "ff-"))).toMatchObject({
			mine: null,
			theirs: null,
			lastShared: 1,
			next: null,
			skipped: [2],
		});
		expect(collectionReadTrack([])).toMatchObject({ lastShared: null, next: null });
	});
});

describe("collection read bodies", () => {
	it("takes only a uuid and a known action", () => {
		expect(CollectionReadBodySchema.safeParse({ shareId: ID, action: "invite" }).success).toBe(
			true,
		);
		expect(CollectionReadBodySchema.safeParse({ shareId: "1", action: "invite" }).success).toBe(
			false,
		);
		expect(CollectionReadBodySchema.safeParse({ shareId: ID, action: "kick" }).success).toBe(false);
	});

	it("bounds the place and the version", () => {
		const parse = (index: unknown, version: unknown) =>
			CollectionReadStartBodySchema.safeParse({ shareId: ID, index, version }).success;
		expect(parse(0, 1)).toBe(true);
		expect(parse(COLLECTION_SHARE_ENTRIES_MAX - 1, 1)).toBe(true);
		expect(parse(COLLECTION_SHARE_ENTRIES_MAX, 1)).toBe(false);
		expect(parse(-1, 1)).toBe(false);
		expect(parse(1.5, 1)).toBe(false);
		expect(parse("2", 1)).toBe(false);
		expect(parse(0, 0)).toBe(false);
		expect(parse(0, 2_000_000_001)).toBe(false);
	});
});
