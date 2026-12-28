import { describe, expect, it } from "vitest";
import { SAVED_MIX_NAME_MAX, SyncPayloadSchema, SyncSavedMixSchema } from "../index";

const saved = {
	mixId: "0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
	name: "Rainy night",
	mix: '{"master":0.4,"layers":{"rain":0.6,"whales":0.2}}',
	deleted: false,
	createdAt: 1,
	updatedAt: 2,
};

describe("SyncSavedMixSchema", () => {
	it("keeps sounds it does not know and cleans the name", () => {
		expect(SyncSavedMixSchema.parse({ ...saved, name: "  Rainy \n night " })).toEqual(saved);
	});

	it("refuses a blank or too long name, a foreign id and anything but a mix", () => {
		for (const bad of [
			{ name: " \u202e " },
			{ name: "x".repeat(SAVED_MIX_NAME_MAX + 1) },
			{ mixId: "night" },
			{ mix: "{}" },
			{ mix: "x".repeat(5000) },
		]) {
			expect(SyncSavedMixSchema.safeParse({ ...saved, ...bad }).success).toBe(false);
		}
	});

	it("an older client that sends no list is not one without mixes", () => {
		const payload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		};
		expect(SyncPayloadSchema.parse(payload).savedMixes).toBeUndefined();
	});
});
