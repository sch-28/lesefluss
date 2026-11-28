import { existsSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

type Db = {
	call(
		op: string,
		sql?: string,
		params?: unknown[],
	): Promise<Record<string, unknown>[] | undefined>;
};
const db = (page: Page, op: string, sql?: string, params?: unknown[]) =>
	page.evaluate(
		({ op, sql, params }) =>
			(window as unknown as { __LESEFLUSS_DESKTOP__: { db: Db } }).__LESEFLUSS_DESKTOP__.db.call(
				op,
				sql,
				params,
			),
		{ op, sql, params },
	);

let launched: LaunchedApp;
test.beforeAll(async () => {
	launched = await launchApp();
});
test.afterAll(async () => {
	await closeApp(launched);
});

test("an empty profile gets lesefluss.db in userData with every migration applied", async () => {
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	expect(existsSync(path.join(launched.userDataDir, "lesefluss.db"))).toBe(true);
	const journal = (
		await import("../../../capacitor/drizzle/meta/_journal.json", { with: { type: "json" } })
	).default as { entries: { tag: string }[] };
	const applied = await db(page, "query", "SELECT count(*) AS n FROM __drizzle_migrations");
	expect(applied?.[0]?.n).toBe(journal.entries.length);
});

test("a reload in the middle of a write transaction keeps nothing of it", async () => {
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await db(page, "execute", "CREATE TABLE IF NOT EXISTS e2e_tx (v TEXT)");
	await db(page, "begin");
	await db(page, "run", "INSERT INTO e2e_tx (v) VALUES (?)", ["half-written"]);
	await page.reload();
	await reachLibrary(page);
	expect(await db(page, "query", "SELECT count(*) AS n FROM e2e_tx")).toEqual([{ n: 0 }]);
	await db(page, "execute", "DROP TABLE e2e_tx");
});

test("after a quit the next start opens the same database, writes kept, an open transaction not", async () => {
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await db(page, "execute", "CREATE TABLE IF NOT EXISTS e2e_kept (v TEXT)");
	await db(page, "run", "INSERT INTO e2e_kept (v) VALUES (?)", ["committed"]);
	await db(page, "begin");
	await db(page, "run", "INSERT INTO e2e_kept (v) VALUES (?)", ["open at quit"]);
	await closeApp(launched, { keepProfile: true });

	launched = await launchApp([], launched.userDataDir);
	const next = await appWindow(launched.app);
	await reachLibrary(next);
	expect(await db(next, "query", "SELECT v FROM e2e_kept")).toEqual([{ v: "committed" }]);
});
