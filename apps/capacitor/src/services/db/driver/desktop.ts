import type { DesktopDb } from "../../desktop";
import type { DbDriver } from "./types";

/**
 * The desktop app's database: a SQLite file in the main process
 * (apps/desktop/src/main/sqlite-host.ts), reached over the shell's bridge.
 * The main process rolls back a transaction this page leaves open when it
 * reloads or crashes.
 */
export function createDesktopDriver(db: DesktopDb): DbDriver {
	const call = async (op: string, sql?: string, params?: unknown[]) => {
		await db.call(op, sql, params);
	};
	return {
		kind: "desktop",
		open: () => call("open"),
		close: () => call("close"),
		deleteDatabase: () => call("deleteDatabase"),
		run: (sql, params = []) => call("run", sql, params),
		query: async (sql, params = []) => (await db.call("query", sql, params)) ?? [],
		execute: (sql) => call("execute", sql),
		begin: () => call("begin"),
		commit: () => call("commit"),
		rollback: () => call("rollback"),
	};
}
