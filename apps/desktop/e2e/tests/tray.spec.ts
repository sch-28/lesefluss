import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

// LESE-126.8: closing to the tray, the show-or-hide shortcut, `lesefluss --toggle`,
// quitting from the tray with the reading position saved, and Settings › Desktop.

type TrayState = {
	trayMenu: { label: string; click?: () => void }[];
	pressHotkey: (() => void) | null;
	flushes: string[];
};

// A desktop that lets apps take global keys; Hyprland is its own case below.
const KDE = { XDG_CURRENT_DESKTOP: "KDE" };

function trayLabels(app: ElectronApplication): Promise<string[]> {
	return app.evaluate(() =>
		(
			globalThis as typeof globalThis & { __LESEFLUSS_E2E__: TrayState }
		).__LESEFLUSS_E2E__.trayMenu.map((item) => item.label),
	);
}

function clickTrayItem(app: ElectronApplication, label: string): Promise<void> {
	return app.evaluate((_electron, wanted) => {
		const item = (
			globalThis as typeof globalThis & { __LESEFLUSS_E2E__: TrayState }
		).__LESEFLUSS_E2E__.trayMenu.find((entry) => entry.label === wanted);
		if (!item?.click) throw new Error(`no tray item ${wanted}`);
		// Run after evaluate returns: Quit ends the process this call talks to.
		setTimeout(item.click, 0);
	}, label);
}

function pressHotkey(app: ElectronApplication): Promise<void> {
	return app.evaluate(() => {
		const press = (globalThis as typeof globalThis & { __LESEFLUSS_E2E__: TrayState })
			.__LESEFLUSS_E2E__.pressHotkey;
		if (!press) throw new Error("no shortcut registered");
		press();
	});
}

function flushes(app: ElectronApplication): Promise<string[]> {
	return app.evaluate(
		() =>
			(globalThis as typeof globalThis & { __LESEFLUSS_E2E__: TrayState }).__LESEFLUSS_E2E__
				.flushes,
	);
}

function isWindowVisible(app: ElectronApplication): Promise<boolean> {
	return app.evaluate(
		({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false,
	);
}

/**
 * A headless window never gets focus, and the shortcut hides only a window in front
 * of the user; so the window says it has focus until it is hidden.
 */
function focusWindow(app: ElectronApplication): Promise<void> {
	return app.evaluate(({ BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows()[0];
		if (!win) return;
		win.isFocused = () => true;
		win.once("hide", () => {
			win.isFocused = () => false;
		});
	});
}

/** What a second `lesefluss --toggle` does: the OS hands its argv to the running app. */
function toggleFromSecondInstance(app: ElectronApplication, arg = "--toggle"): Promise<void> {
	return app.evaluate(({ app }, flag) => {
		app.emit("second-instance", {}, ["/usr/bin/lesefluss", flag], "");
	}, arg);
}

/** Closes the window the way its close button does. */
function closeWindow(app: ElectronApplication): Promise<void> {
	return app.evaluate(({ BrowserWindow }) => {
		setTimeout(() => BrowserWindow.getAllWindows()[0]?.close(), 0);
	});
}

const dbCall = (page: Page, op: string, sql: string, params: unknown[] = []) =>
	page.evaluate(
		({ op, sql, params }) =>
			(
				window as unknown as {
					__LESEFLUSS_DESKTOP__: {
						db: { call(op: string, sql: string, params: unknown[]): Promise<unknown> };
					};
				}
			).__LESEFLUSS_DESKTOP__.db.call(op, sql, params),
		{ op, sql, params },
	) as Promise<Record<string, unknown>[]>;
const query = (page: Page, sql: string, params: unknown[] = []) =>
	dbCall(page, "query", sql, params);

/** A profile whose user has set the shortcut: a fresh install has none (LESE-316). */
async function profileWithShortcut(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "lesefluss-desktop-e2e-"));
	await writeFile(path.join(dir, "prefs.json"), JSON.stringify({ toggleHotkey: "Control+Alt+L" }));
	return dir;
}

const shortcutOf = (app: ElectronApplication) =>
	app.evaluate(
		() =>
			(globalThis as typeof globalThis & { __LESEFLUSS_E2E__: TrayState }).__LESEFLUSS_E2E__
				.pressHotkey !== null,
	);

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
});

test("ac-1: closed with run in background on, the app stays in the tray; the shortcut and --toggle show and hide it", async () => {
	launched = await launchApp([], await profileWithShortcut(), KDE);
	const { app } = launched;
	const page = await appWindow(app);
	await reachLibrary(page);
	await expect.poll(() => trayLabels(app)).toContain("Hide Lesefluss");

	await closeWindow(app);
	await expect.poll(() => isWindowVisible(app)).toBe(false);
	expect(app.process().exitCode).toBeNull();
	await expect.poll(() => trayLabels(app)).toContain("Show Lesefluss");
	await expect.poll(() => flushes(app)).toContain("hide:done");

	await pressHotkey(app);
	await expect.poll(() => isWindowVisible(app)).toBe(true);
	// The throttle lets one toggle through per 400 ms.
	await page.waitForTimeout(450);
	await focusWindow(app);
	await pressHotkey(app);
	await expect.poll(() => isWindowVisible(app)).toBe(false);

	await page.waitForTimeout(450);
	await toggleFromSecondInstance(app);
	await expect.poll(() => isWindowVisible(app)).toBe(true);
	await page.waitForTimeout(450);
	await focusWindow(app);
	await toggleFromSecondInstance(app, "lesefluss://toggle");
	await expect.poll(() => isWindowVisible(app)).toBe(false);

	await page.waitForTimeout(450);
	await toggleFromSecondInstance(app);
	await expect.poll(() => isWindowVisible(app)).toBe(true);
	await expect(page.getByRole("heading", { name: "Library" }).first()).toBeVisible();
});

test("without a tray, closing the window quits", async () => {
	launched = await launchApp([], undefined, { ...KDE, LESEFLUSS_E2E_TRAY: "none" });
	const { app } = launched;
	const page = await appWindow(app);
	await reachLibrary(page);
	const exited = new Promise<void>((resolve) => app.process().once("exit", () => resolve()));
	await closeWindow(app);
	await exited;
	expect(app.process().exitCode).not.toBeNull();
});

test("ac-2: quit from the tray mid-read, the last position is in the database after the restart", async () => {
	test.setTimeout(180_000);
	launched = await launchApp([], undefined, KDE);
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await page.reload();
	await reachLibrary(page);

	const book = path.join(launched.userDataDir, "tray-quit.txt");
	const words = Array.from({ length: 6000 }, (_, i) => `word${i}`);
	const paragraphs = Array.from({ length: 300 }, (_, p) =>
		words.slice(p * 20, p * 20 + 20).join(" "),
	);
	await writeFile(book, paragraphs.join("\n\n"), "utf8");
	await page.evaluate(() => {
		const input = document.createElement("input");
		input.type = "file";
		input.id = "e2e-drop-source";
		input.hidden = true;
		document.body.append(input);
	});
	await page.locator("#e2e-drop-source").setInputFiles(book);
	await page.evaluate(() => {
		const input = document.getElementById("e2e-drop-source") as HTMLInputElement;
		const data = new DataTransfer();
		for (const file of Array.from(input.files ?? [])) data.items.add(file);
		input.remove();
		const fire = (target: EventTarget, type: string) =>
			target.dispatchEvent(
				new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
			);
		fire(document.body, "dragenter");
		const target = document.querySelector('[data-testid="file-drop-target"]');
		if (!target) throw new Error("no drop target");
		fire(target, "dragover");
		fire(target, "drop");
	});
	const add = page.getByRole("button", { name: "Add to library" });
	const card = page.locator('[data-book-title="tray-quit"]');
	await add.or(card).first().waitFor({ timeout: 60_000 });
	if (await add.isVisible()) await add.click();
	await expect(card).toHaveCount(1, { timeout: 60_000 });

	await card.click();
	await page.waitForURL(/\/tabs\/reader\//);
	const bookId = decodeURIComponent(page.url().split("/tabs/reader/")[1]?.split(/[?#]/)[0] ?? "");
	await expect(page.getByText("word0 word1 word2").first()).toBeVisible({ timeout: 60_000 });
	for (let i = 0; i < 4; i++) await page.keyboard.press("PageDown");
	await page.waitForTimeout(300);

	const savedPosition = async (on: Page) => {
		const rows = await query(on, "SELECT word_position AS w FROM books WHERE id = ?", [
			bookId,
		]).catch(() => []);
		return Number(rows[0]?.w ?? 0);
	};
	// The library learns the last book read when the reader is left.
	await page.getByRole("button", { name: "Back" }).click();
	await page.waitForURL((url) => !url.pathname.includes("/tabs/reader/"));
	await expect.poll(() => savedPosition(page)).toBeGreaterThan(0);
	const leftAt = await savedPosition(page);

	const { app } = launched;
	await expect.poll(() => trayLabels(app)).toContain("Continue “tray-quit”");
	await clickTrayItem(app, "Continue “tray-quit”");
	await page.waitForURL(new RegExp(`/tabs/reader/${encodeURIComponent(bookId)}`));
	await page.waitForTimeout(500);
	for (let i = 0; i < 4; i++) await page.keyboard.press("PageDown");
	await page.waitForTimeout(300);

	const exited = new Promise<void>((resolve) => app.process().once("exit", () => resolve()));
	await clickTrayItem(app, "Quit Lesefluss");
	await exited;

	launched = await launchApp([], launched.userDataDir, KDE);
	const next = await appWindow(launched.app);
	await next.waitForFunction(() => "__LESEFLUSS_DESKTOP__" in window);
	await expect.poll(() => savedPosition(next)).toBeGreaterThan(leftAt);
});

test("ac-2: a quit waits for the page to finish saving", async () => {
	launched = await launchApp([], undefined, KDE);
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await dbCall(page, "execute", "CREATE TABLE IF NOT EXISTS e2e_flush (v TEXT)");
	await page.evaluate(() => {
		const desktop = (
			window as unknown as {
				__LESEFLUSS_DESKTOP__: {
					lifecycle: { onFlushRequest(handler: () => Promise<void>): () => void };
					db: { call(op: string, sql: string, params?: unknown[]): Promise<unknown> };
				};
			}
		).__LESEFLUSS_DESKTOP__;
		desktop.lifecycle.onFlushRequest(async () => {
			await new Promise((resolve) => setTimeout(resolve, 1_000));
			await desktop.db.call("run", "INSERT INTO e2e_flush (v) VALUES (?)", ["saved at quit"]);
		});
	});
	const exited = new Promise<void>((resolve) =>
		launched?.app.process().once("exit", () => resolve()),
	);
	await clickTrayItem(launched.app, "Quit Lesefluss");
	await exited;

	launched = await launchApp([], launched.userDataDir, KDE);
	const next = await appWindow(launched.app);
	await reachLibrary(next);
	expect(await query(next, "SELECT v FROM e2e_flush")).toEqual([{ v: "saved at quit" }]);
});

test("ac-3: a shortcut another app holds, Settings › Desktop says so and shows the command to bind", async () => {
	launched = await launchApp([], await profileWithShortcut(), {
		...KDE,
		LESEFLUSS_E2E_HOTKEY: "taken",
	});
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await page
		.getByRole("link", { name: /Settings/ })
		.first()
		.click();
	await page.getByRole("link", { name: /Desktop/ }).click();
	await expect(page.getByRole("heading", { name: "Desktop" }).first()).toBeVisible();
	await expect(page.getByTestId("hotkey-status")).toContainText(
		"Another app already uses this shortcut",
	);
	await expect(page.getByText("lesefluss --toggle", { exact: true })).toBeVisible();
	expect(await trayLabels(launched.app)).toContain("Hide Lesefluss");
});

test("ac-3: on Hyprland, Settings › Desktop shows the bind line for hyprland.conf", async () => {
	launched = await launchApp([], await profileWithShortcut(), { XDG_CURRENT_DESKTOP: "Hyprland" });
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	await page.evaluate(() => {
		history.pushState({}, "", "/tabs/settings/desktop");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(page.getByTestId("hotkey-status")).toContainText(
		"Add this line to your Hyprland config",
	);
	await expect(
		page.getByText("bind = CTRL ALT, L, exec, lesefluss --toggle", { exact: true }),
	).toBeVisible();
	expect(await shortcutOf(launched.app)).toBe(false);
});

test("ac-1 (LESE-316): a fresh install registers no shortcut until the user sets one", async () => {
	launched = await launchApp([], undefined, KDE);
	const page = await appWindow(launched.app);
	await reachLibrary(page);
	expect(await shortcutOf(launched.app)).toBe(false);
});

test("Settings › Desktop: a new shortcut is recorded and start on login writes the autostart entry", async () => {
	launched = await launchApp([], await profileWithShortcut(), KDE);
	const { app, userDataDir } = launched;
	const page = await appWindow(app);
	await reachLibrary(page);
	await page.evaluate(() => {
		history.pushState({}, "", "/tabs/settings/desktop");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(page.getByTestId("hotkey-status")).toContainText("Works anywhere on this desktop");

	await page.getByRole("button", { name: "Change" }).click();
	await page.keyboard.press("Control+Alt+K");
	await expect(page.getByText("Ctrl Alt K", { exact: true })).toBeVisible();
	const prefs = JSON.parse(await readFile(path.join(userDataDir, "prefs.json"), "utf8"));
	expect(prefs.toggleHotkey).toBe("Control+Alt+K");

	await page.getByRole("button", { name: "Change" }).click();
	await page.keyboard.press("Control+C");
	await expect(page.getByText("Lesefluss can't use that shortcut")).toBeVisible();
	await expect(page.getByText("Ctrl Alt K", { exact: true })).toBeVisible();

	await page.getByText("Start on login").click();
	const entry = path.join(userDataDir, "autostart", "lesefluss.desktop");
	await expect.poll(() => readFile(entry, "utf8").catch(() => "")).toContain("--hidden");
	await page.getByText("Start on login").click();
	await expect.poll(() => readFile(entry, "utf8").catch(() => "gone")).toBe("gone");
});
