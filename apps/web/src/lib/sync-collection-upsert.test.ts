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
		const { admitted, refused } = admitCoverImages(
			[row("a", "x".repeat(40)), row("b", "y".repeat(40)), row("c", "z".repeat(20))],
			60,
		);
		expect(admitted.map((c) => c.coverImage?.length)).toEqual([40, undefined, 20]);
		expect(refused).toEqual(["b"]);
	});

	it("leaves a picture that does not fit out of the push, so the stored one stays", () => {
		const {
			admitted: [out],
			refused,
		} = admitCoverImages([row("a", "x".repeat(10))], 0);
		expect(refused).toEqual(["a"]);
		expect(out).not.toHaveProperty("coverImage", expect.any(String));
		expect(out.coverImage).toBeUndefined();
	});

	it("never holds back a cleared picture or a deleted row", () => {
		const { admitted, refused } = admitCoverImages(
			[row("a", null), row("b", "x".repeat(10), true)],
			0,
		);
		expect(admitted[0].coverImage).toBeNull();
		expect(admitted[1].coverImage).toBe("x".repeat(10));
		expect(refused).toEqual([]);
	});

	it("counts only a picture's growth over the stored one, which the quota already holds", () => {
		const { admitted, refused } = admitCoverImages(
			[row("same", "x".repeat(50)), row("smaller", "y".repeat(20)), row("bigger", "z".repeat(40))],
			10,
			new Map([
				["same", 50],
				["smaller", 30],
				["bigger", 25],
			]),
		);
		expect(admitted.map((c) => c.coverImage?.length)).toEqual([50, 20, undefined]);
		expect(refused).toEqual(["bigger"]);
	});
});
