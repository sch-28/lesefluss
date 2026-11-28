import { readdir } from "node:fs/promises";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { largeComic } from "../../../capacitor/e2e/helpers/page-book-fixtures";
import { appWindow, closeApp, type LaunchedApp, launchApp, reachLibrary } from "../helpers/launch";

// LESE-126.6: page books as files in userData/originals, read by ranges over
// original://, imported by dropping them onto the window.

type Served = { name: string; range: string | null; status: number; bytes: number };
type E2EState = { originalRequests: Served[] };

const served = (app: ElectronApplication) =>
	app.evaluate(
		() =>
			(globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: E2EState }).__LESEFLUSS_E2E__
				?.originalRequests ?? [],
	);
const forgetServed = (app: ElectronApplication) =>
	app.evaluate(() => {
		const state = (globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: E2EState })
			.__LESEFLUSS_E2E__;
		if (state) state.originalRequests.length = 0;
	});

const storedFiles = async (launched: LaunchedApp) =>
	(await readdir(path.join(launched.userDataDir, "originals")).catch(() => [])).sort();

const query = (page: Page, sql: string) =>
	page.evaluate(
		(sql) =>
			(
				window as unknown as {
					__LESEFLUSS_DESKTOP__: { db: { call(op: string, sql: string): Promise<unknown> } };
				}
			).__LESEFLUSS_DESKTOP__.db.call("query", sql),
		sql,
	) as Promise<Record<string, unknown>[]>;

async function openLibrary(page: Page): Promise<void> {
	await reachLibrary(page);
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await page.reload();
	await reachLibrary(page);
}

/**
 * Drops files from disk onto the window as the system would: the Files come from a
 * file input, so each has its path, and the drag carries them as "Files".
 */
async function dropFiles(page: Page, files: string[]): Promise<void> {
	await page.evaluate(() => {
		const input = document.createElement("input");
		input.type = "file";
		input.multiple = true;
		input.id = "e2e-drop-source";
		input.hidden = true;
		document.body.append(input);
	});
	await page.locator("#e2e-drop-source").setInputFiles(files);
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
		(window as unknown as { __e2eDrop: () => void }).__e2eDrop = () => {
			const target = document.querySelector('[data-testid="file-drop-target"]');
			if (!target) throw new Error("no drop target");
			fire(target, "dragover");
			fire(target, "drop");
		};
	});
	await expect(page.getByText("Drop to import")).toBeVisible();
	await page.evaluate(() => (window as unknown as { __e2eDrop: () => void }).__e2eDrop());
}

test.describe("a large comic", () => {
	const comic = largeComic();
	let launched: LaunchedApp;

	test.beforeAll(async () => {
		launched = await launchApp();
	});
	test.afterAll(async () => {
		await closeApp(launched);
	});

	test("ac-1: dropped in and opened on its last page, it is only ever read by ranges", async () => {
		test.setTimeout(240_000);
		const page = await appWindow(launched.app);
		await openLibrary(page);
		await forgetServed(launched.app);

		await dropFiles(page, [comic.path]);
		await page.getByRole("button", { name: "Add to library" }).click({ timeout: 120_000 });
		const card = page.locator(`[data-book-title="${comic.title}"]`);
		await expect(card).toHaveCount(1, { timeout: 60_000 });
		expect((await storedFiles(launched)).filter((f) => f.endsWith(".cbz"))).toHaveLength(1);

		await card.click();
		await page.waitForURL(/\/tabs\/reader\//);
		const drawn = (n: number) =>
			page.locator(
				`[data-testid="page-view-page"][data-status="drawn"][aria-label="Page ${n} of ${comic.pages}"]`,
			);
		await expect(drawn(1)).toBeVisible({ timeout: 60_000 });
		await page.keyboard.press("End");
		await expect(drawn(comic.pages)).toBeVisible({ timeout: 60_000 });

		const requests = await served(launched.app);
		expect(requests.length).toBeGreaterThan(0);
		for (const request of requests) {
			expect(request.range, JSON.stringify(request)).toMatch(/^bytes=\d+-\d+$/);
			expect(request.status, JSON.stringify(request)).toBe(206);
		}
		const read = requests.reduce((sum, request) => sum + request.bytes, 0);
		expect(read, `${read} of ${comic.bytes} bytes read`).toBeLessThan(comic.bytes / 10);
	});

	test("ac-3: the same file dropped again links to the original it already has", async () => {
		test.setTimeout(240_000);
		const page = await appWindow(launched.app);
		await page.goto("app://localhost/tabs/library");
		await reachLibrary(page);
		const before = await storedFiles(launched);

		await dropFiles(page, [comic.path]);
		await page.getByRole("button", { name: "Add to library" }).click({ timeout: 120_000 });
		await expect(page.locator(`[data-book-title="${comic.title}"]`)).toHaveCount(2, {
			timeout: 60_000,
		});

		expect(await storedFiles(launched)).toEqual(before);
		const rows = await query(page, "SELECT file_path FROM books WHERE title = 'large-comic'");
		expect(rows).toHaveLength(2);
		expect(rows[0].file_path).toBeTruthy();
		expect(rows[1].file_path).toBe(rows[0].file_path);
	});
});

test("ac-2: a dropped comic cancelled while it copies leaves no book and no file", async () => {
	test.setTimeout(180_000);
	const comic = largeComic();
	const launched = await launchApp([], undefined, { LESEFLUSS_E2E_IMPORT_CHUNK_DELAY_MS: "40" });
	try {
		const page = await appWindow(launched.app);
		await openLibrary(page);

		await dropFiles(page, [comic.path]);
		const notice = page.getByRole("status").filter({ hasText: /Importing a large file, \d+%/ });
		await expect(notice).toBeVisible({ timeout: 30_000 });
		const header = await page.locator("header").first().boundingBox();
		const strip = await notice.boundingBox();
		expect(header && strip && strip.y >= header.y + header.height - 1, "strip below header").toBe(
			true,
		);
		await notice.getByRole("button", { name: "Cancel" }).click();
		await expect(notice).toBeHidden();

		await expect.poll(() => storedFiles(launched), { timeout: 30_000 }).toEqual([]);
		await page.waitForTimeout(1000);
		expect(await storedFiles(launched)).toEqual([]);
		await expect(page.getByRole("button", { name: "Add to library" })).toHaveCount(0);
		expect(await query(page, "SELECT count(*) AS n FROM books")).toEqual([{ n: 0 }]);
	} finally {
		await closeApp(launched);
	}
});
