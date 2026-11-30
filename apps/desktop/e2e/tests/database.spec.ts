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

test("a renderer crash in the middle of a write transaction keeps nothing of it, and the window loads again", async () => {
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await db(page, "execute", "CREATE TABLE IF NOT EXISTS e2e_crash (v TEXT)");
	await db(page, "begin");
	await db(page, "run", "INSERT INTO e2e_crash (v) VALUES (?)", ["half-written"]);
	const { DatabaseSync } = await import("node:sqlite");
	const canWriteFromOutside = () => {
		const other = new DatabaseSync(path.join(launched.userDataDir, "lesefluss.db"));
		try {
			other.exec("BEGIN IMMEDIATE; ROLLBACK");
			return true;
		} catch {
			return false;
		} finally {
			other.close();
		}
	};
	expect(canWriteFromOutside()).toBe(false);
	const renderer = await launched.app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId(),
	);
	if (!renderer) throw new Error("no renderer process");
	process.kill(renderer, "SIGKILL");
	const isAlive = () => {
		try {
			process.kill(renderer, 0);
			return true;
		} catch {
			return false;
		}
	};
	await expect.poll(isAlive).toBe(false);
	await expect.poll(canWriteFromOutside).toBe(true);
	const reloaded = () =>
		launched.app.evaluate(({ BrowserWindow }) => {
			const contents = BrowserWindow.getAllWindows()[0]?.webContents;
			return contents && !contents.isCrashed() && !contents.isLoading()
				? contents.getOSProcessId()
				: 0;
		});
	await expect.poll(reloaded).not.toBe(0);
	expect(await reloaded()).not.toBe(renderer);
	// Playwright cannot follow a crashed page into its reload, so the data is checked after a restart.
	await closeApp(launched, { keepProfile: true });
	launched = await launchApp([], launched.userDataDir);
	const next = await appWindow(launched.app);
	await reachLibrary(next);
	expect(await db(next, "query", "SELECT count(*) AS n FROM e2e_crash")).toEqual([{ n: 0 }]);
	await db(next, "execute", "DROP TABLE e2e_crash");
});

test("the page's SQL reaches no other file than its own database", async () => {
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	const other = path.join(launched.userDataDir, "other.db");
	await expect(db(page, "execute", `ATTACH '${other}' AS other`)).rejects.toThrow(/not authorized/);
	await expect(db(page, "execute", `VACUUM INTO '${other}'`)).rejects.toThrow(/authoriz/);
	expect(existsSync(other)).toBe(false);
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
