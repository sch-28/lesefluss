import { SAVED_MIXES_PUSH_MAX } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { SavedMixRow } from "../../db/schema";
import { buildSavedMixMerge, pushableSavedMixes, savedMixToSync } from "../saved-mix-sync";

const row = (over: Partial<SavedMixRow> = {}): SavedMixRow => ({
	id: "0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
	name: "Night",
	mix: '{"master":0.4,"layers":{"rain":0.6}}',
	deleted: false,
	createdAt: 1_000,
	updatedAt: 2_000,
	...over,
});

describe("saved mix sync", () => {
	it("takes only newer rows, and no tombstone of a mix it never had", () => {
		const newer = row({ name: "Storm", updatedAt: 3_000 });
		expect(buildSavedMixMerge([row()], [savedMixToSync(newer)]).upserts).toEqual([newer]);
		const same = savedMixToSync(row({ name: "Other" }));
		expect(buildSavedMixMerge([row()], [same]).upserts).toEqual([]);
		expect(buildSavedMixMerge([], [savedMixToSync(row({ deleted: true }))]).upserts).toEqual([]);
	});

	it("rejects rows that are no saved mix", () => {
		const good = savedMixToSync(row());
		const bad = [{ ...good, name: "" }, { ...good, mix: "x" }, { ...good, mixId: "1" }, "nonsense"];
		expect(buildSavedMixMerge([], bad)).toEqual({ upserts: [], rejected: 4 });
	});

	it("pushes tombstones, keeps an invalid row local, and past the cap drops tombstones first", () => {
		const { savedMixes, rejected } = pushableSavedMixes([
			row({ deleted: true }),
			row({ id: "not-a-uuid" }),
		]);
		expect(savedMixes).toMatchObject([{ deleted: true }]);
		expect(rejected).toBe(1);

		const tombstones = Array.from({ length: SAVED_MIXES_PUSH_MAX }, () =>
			row({ id: crypto.randomUUID(), deleted: true, updatedAt: 9_000 }),
		);
		const capped = pushableSavedMixes([...tombstones, row()]).savedMixes;
		expect(capped).toHaveLength(SAVED_MIXES_PUSH_MAX);
		expect(capped[0]?.deleted).toBe(false);
	});
});
