// @vitest-environment node
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createDrizzleAdapter } from "../adapter";
import type { DbDriver } from "../driver/types";

vi.mock("../../telemetry", () => ({ reportEvent: () => {}, errorMessage: String }));

function fakeDriver() {
	const calls: string[] = [];
	const driver = {
		kind: "native",
		run: async (s: string) => {
			calls.push(s);
		},
		execute: async (s: string) => {
			calls.push(`execute ${s}`);
		},
		query: async (s: string) => {
			calls.push(s);
			return [{ n: 1 }];
		},
		begin: async () => {
			calls.push("BEGIN");
		},
		commit: async () => {
			calls.push("COMMIT");
		},
		rollback: async () => {
			calls.push("ROLLBACK");
		},
	} as unknown as DbDriver;
	return { driver, calls };
}

describe("a write transaction", () => {
	it("commits what it ran, and other writes wait until it ends", async () => {
		const { driver, calls } = fakeDriver();
		const { db, writeTransaction } = createDrizzleAdapter(() => driver);
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const tx = writeTransaction(async (t) => {
			await t.run(sql`UPDATE a`);
			await gate;
			await t.run(sql`UPDATE b`);
			return 7;
		});
		const outside = db.run(sql`UPDATE c`);
		await Promise.resolve();
		release();
		expect(await tx).toBe(7);
		await outside;
		expect(calls).toEqual(["BEGIN", "UPDATE a", "UPDATE b", "COMMIT", "UPDATE c"]);
	});

	it("reads inside itself without waiting for itself to end", async () => {
		const { driver, calls } = fakeDriver();
		const { writeTransaction } = createDrizzleAdapter(() => driver);
		const n = await writeTransaction(async (t) => {
			await t.run(sql`UPDATE a`);
			return (await t.all(sql`SELECT n`)).length;
		});
		expect(n).toBe(1);
		expect(calls).toEqual(["BEGIN", "UPDATE a", "SELECT n", "COMMIT"]);
	});

	it("rolls back when the commit fails", async () => {
		const { driver, calls } = fakeDriver();
		driver.commit = async () => {
			throw new Error("disk");
		};
		const { writeTransaction } = createDrizzleAdapter(() => driver);
		await expect(writeTransaction(async () => 1)).rejects.toThrow("disk");
		expect(calls).toEqual(["BEGIN", "ROLLBACK"]);
	});

	it("rolls back and rethrows when its work fails", async () => {
		const { driver, calls } = fakeDriver();
		const { writeTransaction } = createDrizzleAdapter(() => driver);
		await expect(
			writeTransaction(async (t) => {
				await t.run(sql`UPDATE a`);
				throw new Error("no");
			}),
		).rejects.toThrow("no");
		expect(calls).toEqual(["BEGIN", "UPDATE a", "ROLLBACK"]);
	});
});

describe("vacuum", () => {
	it("runs outside a transaction, once the write in progress ended (LESE-412.5)", async () => {
		const { driver, calls } = fakeDriver();
		const { writeTransaction, vacuum } = createDrizzleAdapter(() => driver);
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const tx = writeTransaction(async (t) => {
			await t.run(sql`DELETE FROM a`);
			await gate;
		});
		const vacuumed = vacuum();
		await Promise.resolve();
		release();
		await Promise.all([tx, vacuumed]);
		expect(calls).toEqual(["BEGIN", "DELETE FROM a", "COMMIT", "execute VACUUM"]);
	});
});
