// @vitest-environment node

import { afterAll, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0124_ambience" });
afterAll(close);

it("migration 0124 adds ambience switched off and leaves every other setting as it was", () => {
	raw
		.prepare(
			"INSERT INTO settings (id, wpm, reader_theme, rsvp_audio, updated_at) VALUES (1, 520, 'sepia', 1, 5)",
		)
		.run();
	const before = raw.prepare("SELECT * FROM settings").get();

	applyMigration(raw, "0124_ambience");

	expect(raw.prepare("SELECT * FROM settings").get()).toEqual({
		...before,
		ambience_mix: null,
		ambience_on: 0,
	});
});
