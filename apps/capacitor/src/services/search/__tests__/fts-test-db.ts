/**
 * The app's migrations on an in-memory SQLite with FTS5. node:sqlite here is
 * built without FTS5, so the index tests run on the app's own sqlite-wasm; the
 * proxy maps rows positionally like the production adapter.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { assertNamedColumns } from "../../db/__tests__/test-db";
import * as schema from "../../db/schema";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../../drizzle");

type BindValue = string | number | bigint | null | Uint8Array;

export async function createFtsTestDb() {
	const sqlite3 = await sqlite3InitModule();
	const raw = new sqlite3.oo1.DB(":memory:");
	const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8")) as {
		entries: Array<{ tag: string }>;
	};
	for (const { tag } of journal.entries) {
		const file = readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), "utf8");
		for (const statement of file.split("--> statement-breakpoint")) {
			if (statement.trim()) raw.exec(statement);
		}
	}

	const query = (sql: string, params: unknown[] = []) => {
		const bind = params.map((p) =>
			p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p,
		) as BindValue[];
		return raw.exec({
			sql,
			bind: bind.length > 0 ? bind : undefined,
			rowMode: "object",
			returnValue: "resultRows",
		}) as Array<Record<string, unknown>>;
	};

	const db = drizzle<typeof schema>(
		async (sql, params, method) => {
			const rows = query(sql, params);
			if (method === "run") return { rows: [] };
			assertNamedColumns(rows[0], sql);
			if (method === "get") return { rows: rows[0] ? Object.values(rows[0]) : [] };
			return { rows: rows.map((row) => Object.values(row)) };
		},
		{ schema },
	);

	let queue: Promise<unknown> = Promise.resolve();
	/** Serialized like the app's write queue, so a background batch never joins a test's transaction. */
	const writeTransaction = <T>(fn: (tx: typeof db) => Promise<T>): Promise<T> => {
		const next = queue.then(async () => {
			raw.exec("BEGIN");
			try {
				const result = await fn(db);
				raw.exec("COMMIT");
				return result;
			} catch (err) {
				raw.exec("ROLLBACK");
				throw err;
			}
		});
		queue = next.catch(() => {});
		return next;
	};

	return { db, query, writeTransaction, close: () => raw.close() };
}
