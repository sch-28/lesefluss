// @vitest-environment node

import { afterAll, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0127_ambience_auto_start" });
afterAll(close);

it("migration 0127 lets a mix start with a book as before and leaves every other setting as it was", () => {
	raw
		.prepare("INSERT INTO settings (id, wpm, ambience_on, updated_at) VALUES (1, 520, 1, 5)")
		.run();
	const before = raw.prepare("SELECT * FROM settings").get();

	applyMigration(raw, "0127_ambience_auto_start");

	expect(raw.prepare("SELECT * FROM settings").get()).toEqual({
		...before,
		ambience_auto_start: 1,
	});
});
