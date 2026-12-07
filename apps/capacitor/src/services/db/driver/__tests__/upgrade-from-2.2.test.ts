// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import journal from "../../../../../drizzle/meta/_journal.json";
import { applyMigration } from "../../__tests__/test-db";
import { runMigrations } from "../../migrations";
import type { DbDriver, DbRow } from "../types";

// LESE-134.12 ac-3: a phone on 2.2 updates to 3.0. Migrations up to 0061 are byte for byte
// the ones v2.2.0 shipped, so applying them and recording them as its runner did is
// the database a 2.2 install holds. The library is synthetic and large; never real data.

const LAST_2_2 = "0061_first_sitting_at";

function sqliteDriver(raw: DatabaseSync): DbDriver {
	return {
		kind: "opfs",
		async open() {},
		async close() {},
		async deleteDatabase() {},
		async run(sql, params = []) {
			raw.prepare(sql).run(...(params as SQLInputValue[]));
		},
		async query(sql, params = []) {
			return raw.prepare(sql).all(...(params as SQLInputValue[])) as DbRow[];
		},
		async execute(sql) {
			raw.exec(sql);
		},
		async begin() {
			raw.exec("BEGIN");
		},
		async commit() {
			raw.exec("COMMIT");
		},
		async rollback() {
			raw.exec("ROLLBACK");
		},
	};
}

function database22(): DatabaseSync {
	const raw = new DatabaseSync(":memory:");
	raw.exec(
		"CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, tag TEXT NOT NULL UNIQUE, applied_at INTEGER NOT NULL)",
	);
	for (const { tag } of journal.entries) {
		applyMigration(raw, tag);
		raw.prepare("INSERT INTO __drizzle_migrations (tag, applied_at) VALUES (?, ?)").run(tag, 1);
		if (tag === LAST_2_2) return raw;
	}
	throw new Error(`${LAST_2_2} is not in the journal`);
}

const BOOKS = 3_000;
const SERIES = 10;
const CHAPTERS_PER_SERIES = 30;
const SESSIONS = 20_000;
const HIGHLIGHTS = 5_000;
const BOOKMARKS = 2_000;
const ACTIVE_BOOK = "b0000007";

const bookId = (i: number) => `b${String(i).padStart(7, "0")}`;
const words = (i: number) =>
	Array.from({ length: 400 }, (_, w) => `word${(i * 31 + w) % 997}`).join(" ");

/** Every kind of row a 2.2 install holds, with the values a reader builds up over years. */
function seedLibrary(raw: DatabaseSync) {
	raw.exec("BEGIN");
	const book = raw.prepare(
		`INSERT INTO books (id, title, author, file_format, size, is_active, added_at, last_read, source,
			deleted, series_id, chapter_index, chapter_status, word_position, word_count, finished_at,
			updated_at, description, language, status, rating, tags, metadata_updated_at,
			hide_from_profile, origin_key, series_name, series_index, series_updated_at, first_sitting_at)
		 VALUES (?, ?, ?, 'epub', ?, ?, ?, ?, ?, ?, ?, ?, 'fetched', ?, 400, ?, ?, ?, 'de', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const content = raw.prepare(
		"INSERT INTO book_content (book_id, content, chapters, word_index) VALUES (?, ?, ?, ?)",
	);
	for (let i = 0; i < BOOKS; i++) {
		const id = bookId(i);
		const deleted = i % 97 === 0 && id !== ACTIVE_BOOK ? 1 : 0;
		book.run(
			id,
			`Book ${i}`,
			i % 5 ? `Author ${i % 50}` : null,
			2_400 + i,
			id === ACTIVE_BOOK || i === 97 ? 1 : 0,
			1_600_000_000_000 + i,
			i % 3 ? 1_700_000_000_000 + i : null,
			i % 4 ? "gutenberg" : null,
			deleted,
			null,
			null,
			(i * 13) % 400,
			i % 11 === 0 ? 1_710_000_000_000 + i : null,
			1_720_000_000_000 + i,
			i % 7 ? null : `About ${i}`,
			i % 6 ? null : "reading",
			i % 9 ? null : (i % 10) + 1,
			i % 8 ? null : '["scifi"]',
			1_720_000_000_000 + i,
			i % 13 === 0 ? 1 : 0,
			`origin-${i}`,
			null,
			null,
			0,
			i % 2 ? 1_650_000_000_000 + i : null,
		);
		if (!deleted) content.run(id, words(i), i % 2 ? '[{"title":"One","startByte":0}]' : null, null);
	}
	const series = raw.prepare(
		`INSERT INTO series (id, title, author, source_url, toc_url, provider, created_at, updated_at)
		 VALUES (?, ?, 'Serial author', ?, ?, 'royalroad', 1, 2)`,
	);
	let chapterNo = 0;
	for (let s = 0; s < SERIES; s++) {
		const seriesId = `s${String(s).padStart(7, "0")}`;
		series.run(
			seriesId,
			`Serial ${s}`,
			`https://example.test/${s}`,
			`https://example.test/${s}/toc`,
		);
		for (let c = 0; c < CHAPTERS_PER_SERIES; c++) {
			const id = `c${String(chapterNo++).padStart(7, "0")}`;
			book.run(
				id,
				`Chapter ${c}`,
				null,
				900,
				0,
				1_600_000_000_000 + c,
				null,
				"royalroad",
				0,
				seriesId,
				c,
				c % 50,
				null,
				1_720_000_000_000 + c,
				null,
				null,
				null,
				null,
				1,
				0,
				null,
				null,
				null,
				0,
				null,
			);
			content.run(id, words(c), null, null);
		}
	}
	const sessionRow = raw.prepare(
		`INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read,
			wpm_avg, updated_at, start_word, end_word, furthest_word, font_size, segment_wpm)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	for (let i = 0; i < SESSIONS; i++) {
		const start = 1_700_000_000_000 + i * 3_600_000;
		sessionRow.run(
			`r${i}`,
			bookId(i % BOOKS),
			i % 3 ? "scroll" : "rsvp",
			start,
			start + 600_000,
			600_000,
			120,
			i % 3 ? null : 320,
			start + 600_000,
			i % 400,
			(i % 400) + 120,
			i % 5 ? null : (i % 400) + 120,
			i % 4 ? 17 : null,
			i % 3 ? null : "[300,320,340]",
		);
	}
	const highlight = raw.prepare(
		`INSERT INTO highlights (id, book_id, color, note, created_at, updated_at, text, start_word,
			start_char_in_word, end_word, end_char_in_word) VALUES (?, ?, ?, ?, 1, 2, ?, ?, 0, ?, 3)`,
	);
	for (let i = 0; i < HIGHLIGHTS; i++) {
		highlight.run(
			`h${i}`,
			bookId(i % BOOKS),
			i % 2 ? "yellow" : "blue",
			i % 4 ? null : "note",
			"word",
			i % 390,
			(i % 390) + 5,
		);
	}
	const bookmark = raw.prepare(
		"INSERT INTO bookmarks (id, book_id, word, label, deleted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 2)",
	);
	for (let i = 0; i < BOOKMARKS; i++) {
		bookmark.run(
			`m${i}`,
			bookId((i * 7) % BOOKS),
			i % 400,
			i % 3 ? null : "here",
			i % 50 === 0 ? 1 : 0,
		);
	}
	raw.exec(`
		INSERT INTO devices (id, name, last_connected, descriptor_id) VALUES
			('esp-1', 'RSVP nano', 1, NULL),
			('esp-2', 'RSVP nano 2', 2, 'lesefluss-single-book-v1'),
			('other', 'Another kind', 3, 'someone-else-v1');
		INSERT INTO glossary_entries (id, book_id, label, notes, color, created_at, updated_at) VALUES
			('g1', '${bookId(1)}', 'Ana', 'the captain', 'blue', 1, 2), ('g2', NULL, 'Ship', NULL, 'red', 1, 2);
		INSERT INTO reading_goals (id, book_id, mode, started_at, start_word, plan_start_date,
			plan_start_word, target_date, daily_percent, created_at, updated_at)
			VALUES ('goal1', '${bookId(2)}', 'pace', 1, 0, '2026-01-01', 0, '2026-02-01', 3, 1, 2);
		INSERT INTO collections (id, name, sort_order, created_at, updated_at) VALUES ('shelf', 'Shelf', 0, 1, 2);
		INSERT INTO collection_books (collection_id, book_id, updated_at) SELECT 'shelf', id, 2 FROM books WHERE rowid % 5 = 0;
		INSERT INTO book_images (book_id, key, mime, width, height, data) VALUES ('${bookId(3)}', 'cover.jpg', 'image/jpeg', 10, 10, X'FFD8FF');
		INSERT INTO wishlist (id, kind, ref, title, created_at, updated_at) VALUES ('w1', 'gutenberg', '1342', 'Pride', 1, 2);
		INSERT INTO speed_tests (id, reading_wpm, passage_id, created_at, updated_at) VALUES ('t1', 280, 'p1', 1, 2);
		INSERT INTO smart_shelves (id, name, conditions, sort_order, created_at, updated_at) VALUES ('sm', 'Unread', '[]', 0, 1, 2);
		INSERT INTO settings (id, updated_at, wpm, reader_theme) VALUES (1, 5, 420, 'sepia');
	`);
	raw.exec("COMMIT");
}

type Row = Record<string, unknown>;

/**
 * Migration 0102 (LESE-327) is the one row change: a book the old 95 % rule
 * called finished keeps that finish, dated no earlier than it was added.
 */
function withLegacyFinishes(before: Record<string, Row[]>, after: Record<string, Row[]>) {
	const books = before.books.map((row, i) => {
		const count = Number(row.word_count);
		const wasFinished = count > 0 && Number(row.word_position) * 100 >= count * 95;
		if (row.finished_at !== null || !wasFinished) return row;
		const stamped = after.books[i]?.finished_at;
		expect(Number(stamped)).toBeGreaterThanOrEqual(Number(row.added_at));
		return { ...row, finished_at: stamped };
	});
	expect(books.filter((r, i) => r !== before.books[i]).length).toBeGreaterThan(0);
	return { ...before, books };
}

/** Every row of every 2.2 table, in the 2.2 columns only. */
function snapshot(raw: DatabaseSync, tables: Map<string, string[]>) {
	return Object.fromEntries(
		[...tables].map(([table, columns]) => [
			table,
			raw
				.prepare(`SELECT ${columns.map((c) => `"${c}"`).join(", ")} FROM "${table}" ORDER BY rowid`)
				.all(),
		]),
	);
}

function tablesOf(raw: DatabaseSync): Map<string, string[]> {
	const names = raw
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations'",
		)
		.all()
		.map((r) => String(r.name));
	return new Map(
		names.map((name) => [
			name,
			raw
				.prepare(`PRAGMA table_info("${name}")`)
				.all()
				.map((c) => String(c.name)),
		]),
	);
}

describe("a 2.2 database opened by 3.0", () => {
	it("applies every migration since 2.2 once and changes no row a 2.2 install holds, but for its old finishes", {
		timeout: 60_000,
	}, async () => {
		const raw = database22();
		seedLibrary(raw);
		const tables22 = tablesOf(raw);
		const before = snapshot(raw, tables22);
		expect(before.books).toHaveLength(BOOKS + SERIES * CHAPTERS_PER_SERIES);
		expect(before.reading_sessions).toHaveLength(SESSIONS);

		await runMigrations(sqliteDriver(raw));

		const applied = raw
			.prepare("SELECT tag FROM __drizzle_migrations ORDER BY id")
			.all()
			.map((r) => r.tag);
		expect(applied).toEqual(journal.entries.map((e) => e.tag));
		const after = snapshot(raw, tables22);
		expect(after).toEqual(withLegacyFinishes(before, after));

		expect(
			raw
				.prepare(
					`SELECT tokenizer_version, content_rev, content_hash, is_copy, importer_version,
						upgrade_importer_version, original_sha256, position_unit, source_sha256, merged_into, count(*) AS n FROM books GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10`,
				)
				.all(),
		).toEqual([
			{
				tokenizer_version: 1,
				content_rev: 1,
				content_hash: null,
				is_copy: 0,
				importer_version: null,
				upgrade_importer_version: null,
				original_sha256: null,
				position_unit: "word",
				source_sha256: null,
				merged_into: null,
				n: BOOKS + SERIES * CHAPTERS_PER_SERIES,
			},
		]);
		expect(
			raw.prepare("SELECT count(*) AS n FROM book_content WHERE markup IS NOT NULL").get()?.n,
		).toBe(0);
		// The ESP32 holds the active book in the first revision's words; another kind of device is not one.
		expect(
			raw
				.prepare(
					"SELECT device_id, book_id, content_rev, maps, stream_version FROM device_book_revisions ORDER BY device_id",
				)
				.all(),
		).toEqual([
			{
				device_id: "esp-1",
				book_id: ACTIVE_BOOK,
				content_rev: 1,
				maps: "[]",
				stream_version: null,
			},
			{
				device_id: "esp-2",
				book_id: ACTIVE_BOOK,
				content_rev: 1,
				maps: "[]",
				stream_version: null,
			},
		]);
		for (const table of ["own_position_revisions", "book_blobs"]) {
			expect(raw.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
		}

		await runMigrations(sqliteDriver(raw));
		expect(raw.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get()?.n).toBe(
			journal.entries.length,
		);
		expect(snapshot(raw, tables22)).toEqual(after);
	});
});
