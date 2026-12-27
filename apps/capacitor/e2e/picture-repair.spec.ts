import {
	buildEpubBuffer,
	LANDSCAPE_PNG_BASE64,
} from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";

const TITLE = "Torn Pages";
const figure = (page: Page) => page.locator("[data-testid=reader-text] img.lf-image");

const storedPictures = (page: Page) =>
	page.evaluate(async () => {
		const rows = await window.__lesefluss_e2e_db?.query("SELECT sha256 FROM book_blobs");
		const root = await navigator.storage.getDirectory();
		const app = await root.getDirectoryHandle("lesefluss");
		const dir = await app.getDirectoryHandle("blobs");
		const files: string[] = [];
		for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
			files.push(name);
		return { rows: (rows ?? []).map((row) => String(row.sha256)), files };
	});

test("a picture whose import was cut off comes back from the book's file on open (LESE-432.10)", async ({
	page,
}) => {
	await resetStorage(page);
	const buffer = await buildEpubBuffer({
		title: TITLE,
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				body: '<p>Before the map.</p><figure><img src="images/map.png" alt="Map"/></figure><p>After the map.</p>',
			},
		],
		images: [{ href: "images/map.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
	});
	await importEpubViaFilePicker(page, { buffer, fileName: "torn.epub", title: TITLE });
	await expect.poll(async () => (await storedPictures(page)).files.length).toBe(1);
	const [sha256] = (await storedPictures(page)).files;

	await page.evaluate(async (name) => {
		await window.__lesefluss_e2e_db?.execute("DELETE FROM book_blobs");
		const root = await navigator.storage.getDirectory();
		const app = await root.getDirectoryHandle("lesefluss");
		await (await app.getDirectoryHandle("blobs")).removeEntry(name);
	}, sha256);
	expect(await storedPictures(page)).toEqual({ rows: [], files: [] });

	await page.reload();
	await openBookFromLibrary(page, TITLE);
	await expect
		.poll(() => storedPictures(page), { timeout: 20_000 })
		.toEqual({ rows: [sha256], files: [sha256] });
	await expect(figure(page)).toBeVisible();
	await expect
		.poll(() => figure(page).evaluate((img: HTMLImageElement) => img.naturalWidth))
		.toBeGreaterThan(0);
});
