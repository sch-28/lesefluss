// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0102_finished_state" });
afterAll(close);

const finished = () =>
	Object.fromEntries(
		(
			raw.prepare("SELECT id, finished_at, finished_updated_at FROM books").all() as {
				id: string;
				finished_at: number | null;
				finished_updated_at: number;
			}[]
		).map((r) => [r.id, [r.finished_at, r.finished_updated_at]]),
	);

describe("migration 0102 on a library finished under the percent rule", () => {
	it("keeps every book the old rule finished finished, dated from its last reading", () => {
		raw.exec(`
			INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, last_read, deleted, series_id, position_unit, finished_at)
				VALUES ('stamped', 'A', 'epub', 1, 10, 100, 0, 1, 50, 0, NULL, 'word', 40),
				       ('at95', 'B', 'epub', 1, 95, 100, 0, 1, 60, 0, NULL, 'word', NULL),
				       ('at94', 'C', 'epub', 1, 94, 100, 0, 1, 60, 0, NULL, 'word', NULL),
				       ('chapter', 'D', 'html', 1, 100, 100, 0, 1, NULL, 0, 'ser', 'word', NULL),
				       ('lastpage', 'E', 'cbz', 1, 2000, 3000, 0, 7, NULL, 0, NULL, 'page', NULL),
				       ('page2of3', 'F', 'cbz', 1, 1999, 3000, 0, 7, NULL, 0, NULL, 'page', NULL),
				       ('empty', 'G', 'txt', 1, 0, 0, 0, 7, NULL, 0, NULL, 'word', NULL);
			INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, updated_at)
				VALUES ('s1', 'chapter', 'scroll', 20, 30, 10, 5, 0, 5, 0);
		`);

		applyMigration(raw, "0102_finished_state");

		expect(finished()).toEqual({
			stamped: [40, 0],
			at95: [60, 0],
			at94: [null, 0],
			chapter: [30, 0],
			lastpage: [7, 0],
			page2of3: [null, 0],
			empty: [null, 0],
		});
	});
});
