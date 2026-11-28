// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0083_connectors" });
afterAll(close);

describe("migration 0083 on data of the previous shape", () => {
	it("leaves own storage off, the other settings and the wishlist untouched, and adds an empty connectors table", () => {
		raw.exec(
			"INSERT INTO settings (id, wpm, reader_status_line, updated_at) VALUES (1, 420, 1, 5)",
		);
		raw.exec(
			"INSERT INTO wishlist (id, kind, ref, title, created_at, updated_at) VALUES ('w1', 'catalog', 'gutenberg:1', 'Wish', 1, 1)",
		);
		const settingsBefore = raw.prepare("SELECT * FROM settings").get() as Record<string, unknown>;
		const wishlistBefore = raw.prepare("SELECT * FROM wishlist").all();

		applyMigration(raw, "0083_connectors");

		expect(raw.prepare("SELECT * FROM settings").get()).toEqual({
			...settingsBefore,
			use_own_storage: 0,
		});
		expect(raw.prepare("SELECT * FROM wishlist").all()).toEqual(wishlistBefore);
		expect(raw.prepare("SELECT COUNT(*) AS n FROM connectors").get()).toEqual({ n: 0 });
	});

	it("defaults a new connector to https and live", () => {
		raw.exec(
			"INSERT INTO connectors (id, kind, label, display_host, created_at, updated_at) VALUES ('0123abcd', 's3', 'Comics', 'x.example', 1, 1)",
		);
		expect(raw.prepare("SELECT plain_http, deleted FROM connectors").get()).toEqual({
			plain_http: 0,
			deleted: 0,
		});
	});
});
