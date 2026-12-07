// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0081_collection_display" });
afterAll(close);

describe("migration 0081 on a library of the previous shape", () => {
	it("keeps every collection a shelf with no description, its other fields untouched (AC-3)", () => {
		raw.exec(`
			INSERT INTO collections (id, name, sort_order, ordered, series_key, view, created_at, updated_at)
				VALUES ('c1', 'Shelf', 0, 0, NULL, '{"v":1}', 1, 2), ('s1', 'Dune', 1, 1, 'dune', NULL, 3, 4);
		`);
		const before = raw.prepare("SELECT * FROM collections ORDER BY id").all();

		applyMigration(raw, "0081_collection_display");

		const after = raw.prepare("SELECT * FROM collections ORDER BY id").all() as Record<
			string,
			unknown
		>[];
		expect(after).toEqual(
			(before as Record<string, unknown>[]).map((row) => ({
				...row,
				display: null,
				description: null,
			})),
		);
	});
});
