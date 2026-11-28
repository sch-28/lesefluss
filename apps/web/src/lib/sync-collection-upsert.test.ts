import type { SyncCollection } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { admitCoverImages } from "./sync-collection-upsert";

const row = (
	collectionId: string,
	coverImage?: string | null,
	deleted = false,
): SyncCollection => ({
	collectionId,
	name: collectionId,
	sortOrder: 1,
	deleted,
	createdAt: 1,
	updatedAt: 1,
	coverImage,
});

describe("admitCoverImages", () => {
	it("admits pictures in push order while they fit the room left", () => {
		const out = admitCoverImages(
			[row("a", "x".repeat(40)), row("b", "y".repeat(40)), row("c", "z".repeat(20))],
			60,
		);
		expect(out.map((c) => c.coverImage?.length)).toEqual([40, undefined, 20]);
	});

	it("leaves a picture that does not fit out of the push, so the stored one stays", () => {
		const [out] = admitCoverImages([row("a", "x".repeat(10))], 0);
		expect(out).not.toHaveProperty("coverImage", expect.any(String));
		expect(out.coverImage).toBeUndefined();
	});

	it("never holds back a cleared picture or a deleted row", () => {
		const out = admitCoverImages([row("a", null), row("b", "x".repeat(10), true)], 0);
		expect(out[0].coverImage).toBeNull();
		expect(out[1].coverImage).toBe("x".repeat(10));
	});
});
