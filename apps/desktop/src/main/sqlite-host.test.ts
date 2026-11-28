import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isDbCall } from "../shared/ipc-contract";
import { SqliteHost } from "./sqlite-host";

let dir = "";
let host: SqliteHost | null = null;
afterEach(() => {
	host?.close();
	host = null;
	rmSync(dir, { recursive: true, force: true });
});
function openHost() {
	dir = mkdtempSync(path.join(os.tmpdir(), "lesefluss-db-"));
	const file = path.join(dir, "lesefluss.db");
	host = new SqliteHost(file);
	host.call({ op: "open" });
	host.call({
		op: "execute",
		sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, flag INTEGER)",
	});
	return { host, file };
}
const count = (h: SqliteHost) =>
	h.call({ op: "query", sql: "SELECT count(*) AS n FROM t" })?.[0]?.n;

describe("SqliteHost", () => {
	it("writes a file with WAL and foreign keys on", () => {
		const { host: h, file } = openHost();
		expect(existsSync(file)).toBe(true);
		expect(h.call({ op: "query", sql: "PRAGMA journal_mode" })?.[0]).toEqual({
			journal_mode: "wal",
		});
		expect(h.call({ op: "query", sql: "PRAGMA foreign_keys" })?.[0]).toEqual({ foreign_keys: 1 });
	});

	it("returns rows with their columns in select order, which the adapter reads by position", () => {
		const { host: h } = openHost();
		h.call({ op: "run", sql: "INSERT INTO t (name, flag) VALUES (?, ?)", params: ["a", true] });
		h.call({
			op: "run",
			sql: "INSERT INTO t (name, flag) VALUES (?, ?)",
			params: [undefined, false],
		});
		const rows = h.call({ op: "query", sql: "SELECT flag, name, id FROM t ORDER BY id" }) ?? [];
		expect(rows.map((row) => Object.values(row))).toEqual([
			[1, "a", 1],
			[0, null, 2],
		]);
	});

	it("commits and rolls back", () => {
		const { host: h } = openHost();
		h.call({ op: "begin" });
		h.call({ op: "run", sql: "INSERT INTO t (name) VALUES ('kept')" });
		h.call({ op: "commit" });
		h.call({ op: "begin" });
		h.call({ op: "run", sql: "INSERT INTO t (name) VALUES ('dropped')" });
		h.call({ op: "rollback" });
		expect(count(h)).toBe(1);
	});

	it("drops the transaction a reloaded page left open, when the page opens again", () => {
		const { host: h } = openHost();
		h.call({ op: "begin" });
		h.call({ op: "run", sql: "INSERT INTO t (name) VALUES ('half')" });
		h.call({ op: "open" });
		expect(h.isInTransaction).toBe(false);
		expect(count(h)).toBe(0);
	});

	it("rolls back on request only when a transaction is open", () => {
		const { host: h } = openHost();
		expect(h.rollbackIfOpen()).toBe(false);
		h.call({ op: "begin" });
		h.call({ op: "run", sql: "INSERT INTO t (name) VALUES ('half')" });
		expect(h.rollbackIfOpen()).toBe(true);
		expect(count(h)).toBe(0);
	});

	it("deletes the file with its WAL and opens fresh", () => {
		const { host: h, file } = openHost();
		h.call({ op: "close" });
		// What a crash leaves next to the file; a clean close removes them itself.
		writeFileSync(`${file}-wal`, "x");
		writeFileSync(`${file}-shm`, "x");
		h.call({ op: "deleteDatabase" });
		expect(existsSync(file)).toBe(false);
		expect(existsSync(`${file}-wal`)).toBe(false);
		expect(existsSync(`${file}-shm`)).toBe(false);
		expect(() => h.call({ op: "query", sql: "SELECT 1" })).toThrow("Database not open");
	});
});

describe("isDbCall", () => {
	it("accepts only the driver's operations with string sql and array params", () => {
		expect(isDbCall({ op: "query", sql: "SELECT 1", params: [] })).toBe(true);
		expect(isDbCall({ op: "begin" })).toBe(true);
		expect(isDbCall({ op: "drop" })).toBe(false);
		expect(isDbCall({ op: "run", sql: 1 })).toBe(false);
		expect(isDbCall({ op: "run", sql: "x", params: "y" })).toBe(false);
		expect(isDbCall(null)).toBe(false);
	});
});
