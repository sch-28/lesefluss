import { existsSync, rmSync } from "node:fs";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { DbCall } from "../shared/ipc-contract";

// Loaded at run time: esbuild leaves node: builtins alone, but vitest's transform must too.
const { DatabaseSync: Database } = process.getBuiltinModule(
	"node:sqlite",
) as typeof import("node:sqlite");

export type DbRow = Record<string, unknown>;

// node:sqlite takes neither booleans nor undefined; the app's adapter maps
// booleans already, undefined can still come from an optional field.
function toParams(params: unknown[] = []): SQLInputValue[] {
	return params.map((p) =>
		p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p,
	) as SQLInputValue[];
}

/** The desktop app's database: one SQLite file, opened by the worker that owns it. */
export class SqliteHost {
	// Older Node (the test runner's) has no DatabaseSync.isTransaction.
	private hasBegun = false;

	/** `db`: an open connection to wrap, which lets the app's query suite run through the host. */
	constructor(
		private readonly file: string,
		private db: DatabaseSync | null = null,
	) {}

	private get open(): DatabaseSync {
		if (!this.db) throw new Error("Database not open");
		return this.db;
	}

	/** Whether a transaction is open: a renderer that went away mid-write leaves one. */
	get isInTransaction(): boolean {
		if (!this.db) return false;
		const native = (this.db as { isTransaction?: boolean }).isTransaction;
		return typeof native === "boolean" ? native : this.hasBegun;
	}

	call({ op, sql, params }: DbCall): DbRow[] | undefined {
		switch (op) {
			case "open":
				this.openDatabase();
				return;
			case "close":
				this.close();
				return;
			case "deleteDatabase":
				this.close();
				for (const suffix of ["", "-wal", "-shm"]) {
					if (existsSync(this.file + suffix)) rmSync(this.file + suffix);
				}
				return;
			case "run":
				this.open.prepare(requireSql(sql)).run(...toParams(params));
				return;
			case "query":
				return this.open.prepare(requireSql(sql)).all(...toParams(params)) as DbRow[];
			case "execute":
				this.open.exec(requireSql(sql));
				return;
			case "begin":
				this.open.exec("BEGIN");
				this.hasBegun = true;
				return;
			case "commit":
				this.open.exec("COMMIT");
				this.hasBegun = false;
				return;
			case "rollback":
				this.hasBegun = false;
				this.open.exec("ROLLBACK");
				return;
		}
	}

	/** Undoes the transaction a renderer left open when it reloaded or crashed. */
	rollbackIfOpen(): boolean {
		if (!this.isInTransaction) return false;
		this.hasBegun = false;
		this.open.exec("ROLLBACK");
		return true;
	}

	close(): void {
		if (!this.db) return;
		this.rollbackIfOpen();
		this.db.close();
		this.db = null;
	}

	private openDatabase(): void {
		// A reloaded page opens again while the worker still holds the file: keep the
		// connection, but never the transaction the old page left behind.
		if (this.db) {
			this.rollbackIfOpen();
			return;
		}
		const db = new Database(this.file);
		db.exec("PRAGMA journal_mode = WAL");
		db.exec("PRAGMA foreign_keys = ON");
		db.exec("PRAGMA busy_timeout = 5000");
		this.db = db;
	}
}

function requireSql(sql: string | undefined): string {
	if (typeof sql !== "string") throw new Error("db: sql must be a string");
	return sql;
}
