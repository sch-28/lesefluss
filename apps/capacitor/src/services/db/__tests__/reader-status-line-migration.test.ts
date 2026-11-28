// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0082_reader_status_line" });
afterAll(close);

describe("migration 0082 on settings of the previous shape", () => {
	it("leaves the status line off with its default items, the other settings untouched", () => {
		raw.exec("INSERT INTO settings (id, wpm, updated_at) VALUES (1, 420, 5)");
		const before = raw.prepare("SELECT * FROM settings").get() as Record<string, unknown>;

		applyMigration(raw, "0082_reader_status_line");

		expect(raw.prepare("SELECT * FROM settings").get()).toEqual({
			...before,
			reader_status_line: 0,
			reader_status_items: "page,percent,chapterLeft,clock",
		});
	});
});
