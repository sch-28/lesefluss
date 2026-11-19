/**
 * A real SQLite database for query tests.
 *
 * The team rule is not to mock what you own, and the query layer is exactly
 * that: a stubbed `db` would assert that drizzle was called a certain way, not
 * that the SQL answers the question. This runs the app's own migrations against
 * an in-memory database instead.
 *
 * The proxy deliberately mirrors the production Capacitor adapter, which maps
 * result rows *positionally* (`Object.values(row)`). A test that received named
 * columns would miss a whole class of column-order bug that only shows up on
 * device.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync as Database, SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "../schema";

// Vite cannot bundle node:sqlite for a DOM test, so a component test over a real database loads it at run time.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../../drizzle");

interface Journal {
	entries: Array<{ tag: string }>;
}

/** Mirrors `sanitizeParams` in the production adapter: the bridge and
 *  `node:sqlite` both reject booleans, so drizzle's are mapped the same way. */
function toSqliteParams(params: unknown[]): SQLInputValue[] {
	return params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p)) as SQLInputValue[];
}

const PLAIN_COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Android's CapacitorSQLite reads each result column by name, and a computed
 * column without `.as()` is named after its SQL text: the cursor then fails
 * with "Couldn't read row 0 column -1". node:sqlite reads it fine, so the
 * device failure is reproduced here (LESE-125.26).
 */
export function assertNamedColumns(row: Record<string, unknown> | undefined, sql: string) {
	if (!row) return;
	for (const name of Object.keys(row)) {
		if (!PLAIN_COLUMN_NAME.test(name)) {
			throw new Error(`Result column without a plain alias: ${name}\nin: ${sql}`);
		}
	}
}

/** Runs one migration file the way the app's runner splits it. */
export function applyMigration(raw: Database, tag: string): void {
	const sql = readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), "utf8");
	// drizzle separates statements within one migration by this marker.
	for (const statement of sql.split("--> statement-breakpoint")) {
		const trimmed = statement.trim();
		if (trimmed) raw.exec(trimmed);
	}
}

/** `stopBefore` leaves that migration and every later one unapplied, for testing a backfill. */
export function createTestDb(options: { stopBefore?: string } = {}) {
	const raw = new DatabaseSync(":memory:");

	const journal = JSON.parse(
		readFileSync(join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"),
	) as Journal;
	for (const entry of journal.entries) {
		if (entry.tag === options.stopBefore) break;
		applyMigration(raw, entry.tag);
	}

	const db = drizzle<typeof schema>(
		async (sql, params, method) => {
			const statement = raw.prepare(sql);
			const values = toSqliteParams(params);
			if (method === "run") {
				statement.run(...values);
				return { rows: [] };
			}
			const rows = statement.all(...values) as Array<Record<string, unknown>>;
			assertNamedColumns(rows[0], sql);
			if (method === "get") {
				const first = rows[0];
				return { rows: first ? Object.values(first) : [] };
			}
			return { rows: rows.map((row) => Object.values(row)) };
		},
		{ schema },
	);

	return { db, raw, close: () => raw.close() };
}
