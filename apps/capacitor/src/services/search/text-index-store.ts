import { type SQL, sql } from "drizzle-orm";
import { db, writeTransaction } from "../db";
import type { AppDatabase } from "../db/adapter";
import type { Passage } from "./passages";

const FTS_TABLE = "book_text_fts";
const PROBE_TABLE = "temp.book_text_fts_probe";
/** Passages written per transaction, so a long book never holds the write queue for long. */
export const PASSAGES_PER_TRANSACTION = 200;
const ROWS_PER_STATEMENT = 25;

/**
 * Whether this SQLite has FTS5 with `contentless_delete` (3.43+). Probed in a
 * temp table, so a store without it is left untouched.
 */
export async function probeFts(): Promise<boolean> {
	try {
		await db.run(
			sql.raw(
				`CREATE VIRTUAL TABLE ${PROBE_TABLE} USING fts5(x, content='', contentless_delete=1)`,
			),
		);
		await db.run(sql.raw(`DROP TABLE ${PROBE_TABLE}`));
		return true;
	} catch {
		return false;
	}
}

/**
 * Created at runtime, never in a migration: the legacy web store has no FTS5
 * and migrations run on every store. Contentless, so the text is not stored
 * twice; a hit is read back from `book_content` through `book_text_chunks`.
 */
export async function createFtsTable(): Promise<void> {
	await db.run(
		sql.raw(
			`CREATE VIRTUAL TABLE IF NOT EXISTS ${FTS_TABLE} USING fts5(text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')`,
		),
	);
}

export async function ftsTableExists(): Promise<boolean> {
	const rows = await db.values<[string]>(
		sql`SELECT name AS name FROM sqlite_master WHERE type = 'table' AND name = ${FTS_TABLE}`,
	);
	return rows.length > 0;
}

/** Removes the whole index: the FTS table and every passage and state row. */
export async function dropIndex(): Promise<void> {
	await writeTransaction(async (tx) => {
		await tx.run(sql.raw(`DROP TABLE IF EXISTS ${FTS_TABLE}`));
		await tx.run(sql`DELETE FROM book_text_chunks`);
		await tx.run(sql`DELETE FROM search_index_state`);
	});
}

async function deleteBookRows(tx: AppDatabase, bookId: string): Promise<void> {
	await tx.run(
		sql`DELETE FROM ${sql.raw(FTS_TABLE)} WHERE rowid IN (SELECT id FROM book_text_chunks WHERE book_id = ${bookId})`,
	);
	await tx.run(sql`DELETE FROM book_text_chunks WHERE book_id = ${bookId}`);
	await tx.run(sql`DELETE FROM search_index_state WHERE book_id = ${bookId}`);
}

/** Drops a book's passages and its state row, so it counts as not indexed. */
export async function dropBookRows(bookId: string): Promise<void> {
	await writeTransaction((tx) => deleteBookRows(tx, bookId));
}

/**
 * A text book's content signature: a new revision, a new hash or a different
 * length all change it. `octet_length` is read from the record header, so the
 * text is not loaded.
 */
const CONTENT_SIG = sql`b.content_rev || ':' || coalesce(b.content_hash, '') || ':' || octet_length(bc.content)`;

/** Live books with text, never page books: the ones the index covers. */
const ELIGIBLE = sql`b.deleted = 0 AND b.position_unit <> 'page'`;

export type IndexCandidate = { id: string; sig: string | null };

/**
 * The book as the indexer sees it now: its signature when it should be in the
 * index (live, not a page book, with local text), else `sig` null.
 */
export async function candidateOf(bookId: string): Promise<IndexCandidate> {
	const rows = await db.values<[string | null]>(sql`
		SELECT ${CONTENT_SIG} AS sig
		FROM books b JOIN book_content bc ON bc.book_id = b.id
		WHERE b.id = ${bookId} AND ${ELIGIBLE} AND octet_length(bc.content) > 0`);
	return { id: bookId, sig: rows[0]?.[0] ?? null };
}

/** Books to (re)index, the most recently read first, and books whose rows must go. */
export async function reconcilePlan(): Promise<{ stale: string[]; orphans: string[] }> {
	const stale = await db.values<[string]>(sql`
		SELECT b.id AS id
		FROM books b JOIN book_content bc ON bc.book_id = b.id
		LEFT JOIN search_index_state s ON s.book_id = b.id
		WHERE ${ELIGIBLE} AND octet_length(bc.content) > 0
			AND (s.content_sig IS NULL OR s.content_sig <> ${CONTENT_SIG})
		ORDER BY coalesce(b.last_read, 0) DESC, b.id`);
	const orphans = await db.values<[string]>(sql`
		SELECT k.book_id AS id FROM (
			SELECT book_id FROM search_index_state
			UNION SELECT DISTINCT book_id FROM book_text_chunks
		) k
		WHERE NOT EXISTS (
			SELECT 1 FROM books b JOIN book_content bc ON bc.book_id = b.id
			WHERE b.id = k.book_id AND ${ELIGIBLE} AND octet_length(bc.content) > 0
		)`);
	return { stale: stale.map((r) => r[0]), orphans: orphans.map((r) => r[0]) };
}

function insertRows(tx: AppDatabase, head: SQL, rows: SQL[]): Promise<unknown>[] {
	const statements: Promise<unknown>[] = [];
	for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
		statements.push(
			tx.run(sql`${head} ${sql.join(rows.slice(i, i + ROWS_PER_STATEMENT), sql`, `)}`),
		);
	}
	return statements;
}

/**
 * Writes one batch of a book's passages. The first batch replaces the book's
 * old rows; the last one records `sig`, so a run cut short leaves the book
 * stale and the next reconcile redoes it.
 */
export async function writePassageBatch(
	bookId: string,
	text: string,
	batch: Passage[],
	options: { first: boolean; lastSig: string | null },
): Promise<void> {
	await writeTransaction(async (tx) => {
		if (options.first) await deleteBookRows(tx, bookId);
		const [top] = await tx.values<[number | null]>(
			sql`SELECT max(id) AS max_id FROM book_text_chunks`,
		);
		let id = Number(top?.[0] ?? 0) + 1;
		const ftsRows: SQL[] = [];
		const chunkRows: SQL[] = [];
		for (const passage of batch) {
			ftsRows.push(sql`(${id}, ${text.slice(passage.start, passage.start + passage.length)})`);
			chunkRows.push(sql`(${id}, ${bookId}, ${passage.start}, ${passage.length})`);
			id++;
		}
		for (const statement of insertRows(
			tx,
			sql.raw(`INSERT INTO ${FTS_TABLE}(rowid, text) VALUES`),
			ftsRows,
		)) {
			await statement;
		}
		for (const statement of insertRows(
			tx,
			sql`INSERT INTO book_text_chunks(id, book_id, start_char, length) VALUES`,
			chunkRows,
		)) {
			await statement;
		}
		if (options.lastSig !== null) {
			await tx.run(sql`
				INSERT INTO search_index_state(book_id, content_sig, indexed_at)
				VALUES (${bookId}, ${options.lastSig}, ${Date.now()})
				ON CONFLICT(book_id) DO UPDATE SET content_sig = excluded.content_sig, indexed_at = excluded.indexed_at`);
		}
	});
}

/** Records a book whose text yields no passage as indexed, so it is not retried on every start. */
export async function markIndexed(bookId: string, sig: string): Promise<void> {
	await writePassageBatch(bookId, "", [], { first: true, lastSig: sig });
}

export type IndexCounts = {
	books: { searchable: number; total: number };
	chapters: { searchable: number; total: number };
};

/**
 * Live text books and series chapters, and how many of them the index holds
 * at their current text. A book without local text counts as not searchable yet.
 */
export async function indexCounts(): Promise<IndexCounts> {
	const rows = await db.values<[number, number, number | null]>(sql`
		SELECT (b.series_id IS NOT NULL) AS chapter, count(*) AS total,
			sum(CASE WHEN s.content_sig = ${CONTENT_SIG} THEN 1 ELSE 0 END) AS searchable
		FROM books b
		LEFT JOIN book_content bc ON bc.book_id = b.id
		LEFT JOIN search_index_state s ON s.book_id = b.id
		WHERE ${ELIGIBLE}
		GROUP BY (b.series_id IS NOT NULL)`);
	const counts: IndexCounts = {
		books: { searchable: 0, total: 0 },
		chapters: { searchable: 0, total: 0 },
	};
	for (const [chapter, total, searchable] of rows) {
		const target = Number(chapter) ? counts.chapters : counts.books;
		target.total = Number(total);
		target.searchable = Number(searchable ?? 0);
	}
	return counts;
}

/** Bytes the index takes: the FTS5 data and the passage table. */
export async function indexSizeBytes(): Promise<number> {
	if (!(await ftsTableExists())) return 0;
	const [fts] = await db.values<[number | null]>(
		sql.raw(`SELECT sum(length(block)) AS bytes FROM ${FTS_TABLE}_data`),
	);
	const [chunks] = await db.values<[number]>(
		sql`SELECT count(*) AS row_count FROM book_text_chunks`,
	);
	// A passage row is four integers and a book id, about 64 bytes on disk.
	return Number(fts?.[0] ?? 0) + Number(chunks?.[0] ?? 0) * 64;
}

export type PassageHit = {
	bookId: string;
	bookTitle: string;
	start: number;
	length: number;
	/** Changes whenever the book is indexed again, so facts about its text can be kept by it. */
	indexedAs: string;
	/**
	 * About where the reader's saved place sits in the text, in UTF-16 offsets: the saved word's
	 * share of the words applied to the indexed text's length, as the text itself is not read here.
	 */
	readerChar: number;
};

/**
 * Passages matching an FTS5 expression, best first. Only books indexed at
 * their current text count, so a passage's offsets always fit the text read
 * back. `match` must come from `ftsMatch`, never from user input directly.
 */
export async function searchPassages(match: string, limit: number): Promise<PassageHit[]> {
	const rows = await db.values<[string, string, number, number, string, number]>(sql`
		SELECT c.book_id AS book_id, b.title AS title, c.start_char AS start_char, c.length AS length,
			s.content_sig || '@' || s.indexed_at AS indexed_as,
			CASE WHEN b.word_count > 0
				THEN min(b.word_position, b.word_count) * 1.0 / b.word_count *
					(SELECT max(t.start_char + t.length) FROM book_text_chunks t WHERE t.book_id = b.id)
				ELSE 0 END AS reader_char
		FROM ${sql.raw(FTS_TABLE)}
		JOIN book_text_chunks c ON c.id = ${sql.raw(FTS_TABLE)}.rowid
		JOIN books b ON b.id = c.book_id
		JOIN book_content bc ON bc.book_id = b.id
		JOIN search_index_state s ON s.book_id = b.id AND s.content_sig = ${CONTENT_SIG}
		WHERE ${sql.raw(FTS_TABLE)} MATCH ${match} AND ${ELIGIBLE}
		ORDER BY bm25(${sql.raw(FTS_TABLE)})
		LIMIT ${limit}`);
	return rows.map(([bookId, bookTitle, start, length, indexedAs, readerChar]) => ({
		bookId,
		bookTitle,
		start: Number(start),
		length: Number(length),
		indexedAs: String(indexedAs),
		readerChar: Math.floor(Number(readerChar) || 0),
	}));
}
