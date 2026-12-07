import { readFile } from "node:fs/promises";
import type { SyncResponse } from "@lesefluss/core";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiAs, authFile, getJson, postJson, resetAppStorage, type UserKey } from "./support/app";

const BOOK_ID = "e2eb4c01";
const TITLE = "The Backup Drill";
const CONTENT = Array.from(
	{ length: 80 },
	(_, i) => `Paragraph ${i + 1} follows the drill through the archive and back into a new home.`,
).join("\n\n");
const POSITION = 240;
const HIGHLIGHT_ID = "e2e-drill-highlight";
const SESSION_ID = "e2e-drill-session";

async function signedInApp(browser: Browser, user: UserKey, path: string) {
	const context = await browser.newContext({ storageState: authFile(user), acceptDownloads: true });
	const page = await context.newPage();
	await resetAppStorage(page);
	await page.goto(path);
	return { context, page };
}

async function seedSourceAccount() {
	const api = await apiAs("gus");
	const now = Date.now();
	await postJson(api, "/api/sync", {
		books: [
			{
				bookId: BOOK_ID,
				title: TITLE,
				author: "E2E",
				fileSize: CONTENT.length,
				wordCount: CONTENT.split(/\s+/).length,
				wordPosition: POSITION,
				content: CONTENT,
				metadataUpdatedAt: now,
				updatedAt: now,
			},
		],
		settings: null,
		highlights: [
			{
				highlightId: HIGHLIGHT_ID,
				bookId: BOOK_ID,
				startWord: 20,
				startCharInWord: 0,
				endWord: 24,
				endCharInWord: 0,
				color: "pink",
				note: "kept through the drill",
				deleted: false,
				createdAt: now - 60_000,
				updatedAt: now - 60_000,
			},
		],
		readingSessions: [
			{
				sessionId: SESSION_ID,
				bookId: BOOK_ID,
				mode: "scroll",
				startedAt: now - 600_000,
				endedAt: now - 300_000,
				durationMs: 300_000,
				wordsRead: POSITION,
				startWord: 0,
				endWord: POSITION,
				wpmAvg: 48,
				updatedAt: now - 300_000,
			},
		],
	});
	await api.dispose();
}

async function exportBackup(page: Page): Promise<{ name: string; buffer: Buffer }> {
	const card = page.getByTestId("full-backup");
	await expect(card.getByText("1 book", { exact: true })).toBeVisible({ timeout: 20_000 });
	const download = page.waitForEvent("download");
	await card.getByRole("button", { name: "Export full backup" }).click();
	const file = await download;
	await expect(card.getByTestId("backup-done")).toBeVisible();
	return { name: file.suggestedFilename(), buffer: await readFile(await file.path()) };
}

function hasDrillData(data: SyncResponse): boolean {
	const book = data.books.find((b) => b.bookId === BOOK_ID);
	const highlight = data.highlights.find((h) => h.highlightId === HIGHLIGHT_ID);
	const session = data.readingSessions.find((s) => s.sessionId === SESSION_ID);
	return (
		book?.wordPosition === POSITION &&
		highlight?.deleted === false &&
		highlight.startWord === 20 &&
		highlight.endWord === 24 &&
		highlight.color === "pink" &&
		highlight.note === "kept through the drill" &&
		session?.mode === "scroll" &&
		session.durationMs === 300_000 &&
		session.wordsRead === POSITION &&
		session.startWord === 0 &&
		session.endWord === POSITION
	);
}

test("a backup exported from one account restores into a fresh one with position, highlight and session intact", async ({
	browser,
}) => {
	await seedSourceAccount();

	const source = await signedInApp(browser, "gus", "/app/tabs/settings/export");
	const backup = await exportBackup(source.page);
	await source.context.close();

	const target = await signedInApp(browser, "hal", "/app/tabs/settings/export");
	const page = target.page;
	await expect(page.getByTestId("full-backup").getByText("0 books")).toBeVisible({
		timeout: 20_000,
	});
	const card = page.getByTestId("restore-backup");
	const chooser = page.waitForEvent("filechooser");
	await card.getByRole("button", { name: "Choose backup file…" }).click();
	await (await chooser).setFiles({
		name: backup.name,
		mimeType: "application/zip",
		buffer: backup.buffer,
	});

	const preview = card.getByTestId("restore-preview");
	await expect(preview).toContainText("Books in the backup1");
	await expect(preview).toContainText("New to this library1");
	await expect(preview).toContainText("Highlights1");
	await expect(preview).toContainText("Reading sessions1");
	await card.getByRole("button", { name: "Restore", exact: true }).click();

	const summary = card.getByTestId("restore-summary");
	await expect(summary).toContainText("Books added1", { timeout: 20_000 });
	await expect(summary).toContainText("Highlights added1");
	await expect(summary).toContainText("Reading sessions added1");

	await card.getByRole("button", { name: "Go to library" }).click();
	await expect(page.locator(`[data-book-title="${TITLE}"]`)).toHaveCount(1);

	// hal's account starts empty, so whatever reaches the server came from the restored local rows.
	const hal = await apiAs("hal");
	await expect
		.poll(async () => hasDrillData(await getJson<SyncResponse>(hal, "/api/sync")), {
			timeout: 30_000,
		})
		.toBe(true);
	await hal.dispose();
	await target.context.close();
});
