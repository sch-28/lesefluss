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

type QueryHost = {
	call(call: {
		op: "run" | "query";
		sql: string;
		params: SQLInputValue[];
	}): Array<Record<string, unknown>> | undefined;
};

/**
 * LESEFLUSS_TEST_DB_HOST names a module whose SqliteHost every query goes through:
 * apps/desktop's test script passes its database host (LESE-126.2), so this suite
 * also proves the desktop app's queries. `raw` stays the same connection.
 */
const hostModule = process.env.LESEFLUSS_TEST_DB_HOST;
const DesktopHost = hostModule
	? (
			(await import(/* @vite-ignore */ hostModule)) as {
				SqliteHost: new (file: string, db: Database) => QueryHost;
			}
		).SqliteHost
	: null;

/** `stopBefore` leaves that migration and every later one unapplied, for testing a backfill. */
export function createTestDb(options: { stopBefore?: string } = {}) {
	const raw = new DatabaseSync(":memory:");
	const host = DesktopHost ? new DesktopHost(":memory:", raw) : null;

	const journal = JSON.parse(
		readFileSync(join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"),
	) as Journal;
	for (const entry of journal.entries) {
		if (entry.tag === options.stopBefore) break;
		applyMigration(raw, entry.tag);
	}

	const db = drizzle<typeof schema>(
		async (sql, params, method) => {
			const values = toSqliteParams(params);
			if (method === "run") {
				if (host) host.call({ op: "run", sql, params: values });
				else raw.prepare(sql).run(...values);
				return { rows: [] };
			}
			const rows = (
				host
					? (host.call({ op: "query", sql, params: values }) ?? [])
					: raw.prepare(sql).all(...values)
			) as Array<Record<string, unknown>>;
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
