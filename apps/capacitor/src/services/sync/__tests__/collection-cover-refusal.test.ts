import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Collection } from "../../db/schema";
import {
	clearReportedCollectionCovers,
	type KeptCollectionCover,
	keptCollectionCoverMessage,
	onCollectionCoversKept,
	reportRefusedCollectionCovers,
} from "../collection-cover-refusal";

const preferenceStore = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
	},
}));

const shelf = (id: string, updatedAt = 1) => ({ id, name: `Shelf ${id}`, updatedAt }) as Collection;

describe("a collection picture the server refused for full storage", () => {
	let told: KeptCollectionCover[][];
	beforeEach(() => {
		preferenceStore.clear();
		told = [];
		return onCollectionCoversKept((kept) => told.push(kept));
	});

	it("is announced once, though every push resends it and is refused again", async () => {
		const pushed = [shelf("a"), shelf("b")];
		await reportRefusedCollectionCovers(["a"], pushed);
		await reportRefusedCollectionCovers(["a"], pushed);
		expect(told).toEqual([[{ id: "a", name: "Shelf a" }]]);
	});

	it("is announced again once the user picks a new picture", async () => {
		await reportRefusedCollectionCovers(["a"], [shelf("a", 1)]);
		await reportRefusedCollectionCovers(["a"], [shelf("a", 2)]);
		expect(told).toHaveLength(2);
	});

	it("is news again after a push where it fit", async () => {
		await reportRefusedCollectionCovers(["a"], [shelf("a")]);
		await reportRefusedCollectionCovers([], [shelf("a")]);
		await reportRefusedCollectionCovers(["a"], [shelf("a")]);
		expect(told).toHaveLength(2);
	});

	it("is news again after the account changes", async () => {
		await reportRefusedCollectionCovers(["a"], [shelf("a")]);
		await clearReportedCollectionCovers();
		await reportRefusedCollectionCovers(["a"], [shelf("a")]);
		expect(told).toHaveLength(2);
	});

	it("names the collection, or counts several", () => {
		expect(keptCollectionCoverMessage([{ id: "a", name: "Comics" }])).toBe(
			'Not enough space in Lesefluss cloud. The picture of "Comics" is not backed up.',
		);
		expect(
			keptCollectionCoverMessage([
				{ id: "a", name: "Comics" },
				{ id: "b", name: "Novels" },
			]),
		).toBe("Not enough space in Lesefluss cloud. 2 collection pictures are not backed up.");
	});
});
