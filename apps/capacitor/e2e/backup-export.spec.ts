import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { seedLibrary } from "./helpers/library-books";
import { resetStorage } from "./helpers/storage";

const BOOKS = [
	{ title: "Backup One", creator: "A. Author", paragraphs: 40 },
	{ title: "Backup Two", creator: "B. Author", paragraphs: 40 },
];

test("a full backup builds in a worker, on disk in OPFS, and downloads a complete zip", async ({
	page,
}) => {
	await resetStorage(page);
	await seedLibrary(page, BOOKS);

	const workers: string[] = [];
	page.on("worker", (worker) => workers.push(worker.url()));

	await page.goto("/tabs/settings/export");
	const card = page.getByTestId("full-backup");
	await expect(card.getByText("2 books")).toBeVisible();
	const downloadPromise = page.waitForEvent("download");
	await card.getByRole("button", { name: "Export full backup" }).click();
	const download = await downloadPromise;

	expect(download.suggestedFilename()).toMatch(/^lesefluss-backup-\d{4}-\d{2}-\d{2}\.zip$/);
	await expect(card.getByTestId("backup-done")).toContainText("Backup downloaded");
	expect(workers.some((url) => url.includes("archive.worker"))).toBe(true);

	const onDisk = await page.evaluate(async (name) => {
		const root = await navigator.storage.getDirectory();
		const app = await root.getDirectoryHandle("lesefluss");
		const dir = await app.getDirectoryHandle("backups");
		return (await (await dir.getFileHandle(name)).getFile()).size;
	}, download.suggestedFilename());

	const bytes = await readFile(await download.path());
	expect(bytes.length).toBe(onDisk);
	const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
	const manifest = JSON.parse((await zip.file("manifest.json")?.async("string")) ?? "{}");
	expect(manifest).toMatchObject({
		format: "lesefluss-backup",
		counts: { books: 2, bookContents: 2 },
	});
	const books = JSON.parse((await zip.file("data/books.json")?.async("string")) ?? "[]");
	expect(books.map((b: { title: string }) => b.title).sort()).toEqual(["Backup One", "Backup Two"]);
	for (const book of books as { bookId: string }[]) {
		expect(zip.file(`books/${book.bookId}/content.json`)).not.toBeNull();
	}

	await card.getByRole("button", { name: "New backup" }).click();
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const root = await navigator.storage.getDirectory();
				const app = await root.getDirectoryHandle("lesefluss");
				const dir = await app.getDirectoryHandle("backups");
				const names: string[] = [];
				for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
					names.push(name);
				}
				return names;
			}),
		)
		.toEqual([]);
});

test("a finished web backup left in OPFS is gone after the next app start", async ({ page }) => {
	await resetStorage(page);
	await seedLibrary(page, BOOKS);
	await page.goto("/tabs/settings/export");
	const card = page.getByTestId("full-backup");
	const downloadPromise = page.waitForEvent("download");
	await card.getByRole("button", { name: "Export full backup" }).click();
	await downloadPromise;
	await expect(card.getByTestId("backup-done")).toBeVisible();

	await page.reload();
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const app = await (await navigator.storage.getDirectory()).getDirectoryHandle("lesefluss");
				return app.getDirectoryHandle("backups").then(
					() => "present",
					(err: DOMException) => err.name,
				);
			}),
		)
		.toBe("NotFoundError");
});
