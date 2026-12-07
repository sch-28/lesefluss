import { describe, expect, it, vi } from "vitest";
import { createDesktopDriver } from "../desktop";

describe("the desktop driver (LESE-126.2)", () => {
	it("sends each driver method to the shell's database as one call", async () => {
		const call = vi.fn(async (op: string) => (op === "query" ? [{ a: 1 }] : undefined));
		const driver = createDesktopDriver({ call });
		expect(driver.kind).toBe("desktop");
		await driver.open();
		await driver.run("INSERT INTO t VALUES (?)", [1]);
		expect(await driver.query("SELECT a FROM t", [2])).toEqual([{ a: 1 }]);
		await driver.execute("CREATE TABLE x (y)");
		await driver.begin();
		await driver.commit();
		await driver.rollback();
		await driver.deleteDatabase();
		await driver.close();
		expect(call.mock.calls).toEqual([
			["open", undefined, undefined],
			["run", "INSERT INTO t VALUES (?)", [1]],
			["query", "SELECT a FROM t", [2]],
			["execute", "CREATE TABLE x (y)", undefined],
			["begin", undefined, undefined],
			["commit", undefined, undefined],
			["rollback", undefined, undefined],
			["deleteDatabase", undefined, undefined],
			["close", undefined, undefined],
		]);
	});

	it("reads no rows as an empty list and passes failures on", async () => {
		const driver = createDesktopDriver({
			call: async (op) => {
				if (op === "run") throw new Error("UNIQUE constraint failed: t.a");
				return undefined;
			},
		});
		expect(await driver.query("SELECT 1")).toEqual([]);
		await expect(driver.run("INSERT INTO t VALUES (1)")).rejects.toThrow(
			"UNIQUE constraint failed",
		);
	});
});
