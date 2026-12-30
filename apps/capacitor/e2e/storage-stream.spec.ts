import { readFileSync } from "node:fs";
import { expect, type Page, type Route, test } from "@playwright/test";
import { shortComic, smallComic } from "./helpers/page-book-fixtures";
import { importAndOpen } from "./helpers/page-view-perf";

/**
 * LESE-270.4: a comic in the user's S3 storage streams by ranged reads, Keep
 * offline downloads it and off streams it again, and a storage that only sends
 * whole files is told apart. The bucket is a route in the page, not a server;
 * the connection lives in the dev build's in-memory secure store, so every step
 * after the setup navigates inside the app and never reloads.
 */
const BUCKET = "https://s3.mock.test/bucket/";
const PATH = "comics/small-comic.cbz";

type Bucket = { file: Buffer; ranged: string[]; whole: number; sendsRanges: boolean };

async function serveBucket(page: Page, file: Buffer, sendsRanges = true): Promise<Bucket> {
	const bucket: Bucket = { file, ranged: [], whole: 0, sendsRanges };
	const cors = {
		"access-control-allow-origin": "*",
		"access-control-allow-headers": "*",
		"access-control-expose-headers": "content-range, content-length",
	};
	await page.route(`${BUCKET}**`, async (route: Route) => {
		const request = route.request();
		const { file } = bucket;
		if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
		const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range ?? "");
		if (range && bucket.sendsRanges) {
			const start = Number(range[1]);
			const end = Math.min(Number(range[2]), file.length - 1);
			bucket.ranged.push(`${start}-${end}`);
			return route.fulfill({
				status: 206,
				headers: { ...cors, "content-range": `bytes ${start}-${end}/${file.length}` },
				body: file.subarray(start, end + 1),
			});
		}
		if (request.method() === "HEAD")
			return route.fulfill({
				status: 200,
				headers: { ...cors, "content-length": `${file.length}` },
			});
		bucket.whole++;
		return route.fulfill({ status: 200, headers: cors, body: file });
	});
	return bucket;
}

/** The book now lives in the bucket and not on this device; returns nothing until the app saw it. */
async function moveToStorage(page: Page, bookId: string) {
	await page.evaluate(
		async ({ bookId, path }) => {
			const load = (module: string) => import(/* @vite-ignore */ module);
			const connections = await load("/services/connectors/connections.ts");
			const row = await connections.saveConnection({
				label: "Test bucket",
				config: {
					kind: "s3",
					endpoint: "https://s3.mock.test",
					region: "auto",
					bucket: "bucket",
					prefix: "",
					pathStyle: true,
					accessKeyId: "TESTKEY",
					secretAccessKey: "TESTSECRET",
					plainHttpConfirmed: false,
				},
			});
			const books = await load("/services/db/queries/books.ts");
			await books.updateBook(bookId, { sourceConnectorId: row.id, sourcePath: path });
			await (await load("/services/connectors/streamed-book.ts")).stopKeepingOffline(bookId);
			await (await load("/services/query-client.ts")).queryClient.invalidateQueries();
		},
		{ bookId, path: PATH },
	);
}

const goTo = (page: Page, to: string, id: string) =>
	page.evaluate(
		async ({ to, id, routerModule }) => {
			const { router } = await import(/* @vite-ignore */ routerModule);
			await router.navigate({ to, params: { id } });
		},
		{ to, id, routerModule: "/router.tsx" },
	);

const drawnPage = (page: Page) =>
	page.locator('[data-testid="page-view-page"][data-status="drawn"]').first();

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
]) {
	test.describe(`a book in the user's storage at ${viewport.width}px`, () => {
		test.use({ viewport });

		test("streams in parts, keeps offline and streams again", async ({ page }) => {
			const comic = smallComic();
			const file = readFileSync(comic.path);
			const bucket = await serveBucket(page, file);
			const { bookId } = await importAndOpen(page, comic, true);
			await moveToStorage(page, bookId);

			await expect(drawnPage(page)).toBeVisible({ timeout: 30_000 });
			expect(bucket.ranged.length).toBeGreaterThan(0);
			expect(bucket.whole).toBe(0);
			await page.screenshot({ path: test.info().outputPath("streamed.png") });

			await goTo(page, "/tabs/library/book/$id", bookId);
			const row = page.getByTestId("keep-offline");
			await expect(row).toContainText(
				"Streams as you read. Turn on to download it to this device.",
			);
			const toggle = row.getByRole("switch");
			await expect(toggle).not.toBeChecked();
			await toggle.click();
			await expect(row).toContainText(/Keep offline · \d/, { timeout: 30_000 });
			await expect(toggle).toBeChecked();
			await page.screenshot({ path: test.info().outputPath("kept.png"), fullPage: true });

			await toggle.click();
			await expect(toggle).not.toBeChecked();
			await expect(row).toContainText(
				"Streams as you read. Turn on to download it to this device.",
			);
			const before = bucket.ranged.length;
			await goTo(page, "/tabs/reader/$id", bookId);
			await expect(drawnPage(page)).toBeVisible({ timeout: 30_000 });
			expect(bucket.ranged.length).toBeGreaterThan(before);
		});

		test("a file replaced by a shorter one opens at its last page and says so (LESE-437)", async ({
			page,
		}) => {
			const comic = smallComic();
			const bucket = await serveBucket(page, readFileSync(comic.path));
			const { bookId } = await importAndOpen(page, comic, true);
			await moveToStorage(page, bookId);
			await expect(drawnPage(page)).toBeVisible({ timeout: 30_000 });
			const slider = page.locator("[role=slider][aria-label='Page']");
			// A press while the view still settles is lost.
			await expect(async () => {
				await page.keyboard.press("ArrowRight");
				await expect(slider).toHaveAttribute("aria-valuetext", "Page 6 of 6", { timeout: 700 });
			}).toPass({ timeout: 30_000 });
			await goTo(page, "/tabs/library/book/$id", bookId);

			bucket.file = readFileSync(shortComic().path);
			await goTo(page, "/tabs/reader/$id", bookId);
			await expect(
				page.getByText("This book's file changed in your storage. It now has 4 pages."),
			).toBeVisible({ timeout: 30_000 });
			const lastPage = page.locator('[data-status="drawn"][aria-label="Page 4 of 4"]');
			await expect(lastPage).toBeInViewport();
			await expect(slider).toHaveAttribute("aria-valuetext", "Page 4 of 4");
			await expect(page.getByRole("alert")).toHaveCount(0);
			await page.screenshot({ path: test.info().outputPath("replaced.png") });

			const again = page.getByText("This book's file changed in your storage");
			await expect(again).toHaveCount(0, { timeout: 20_000 });
			await goTo(page, "/tabs/library/book/$id", bookId);
			await goTo(page, "/tabs/reader/$id", bookId);
			await expect(lastPage).toBeInViewport({ timeout: 30_000 });
			await expect(again).toHaveCount(0);
		});

		test("a storage that only sends whole files offers Keep offline", async ({ page }) => {
			const comic = smallComic();
			await serveBucket(page, readFileSync(comic.path), false);
			const { bookId } = await importAndOpen(page, comic, true);
			await moveToStorage(page, bookId);
			await expect(page.getByRole("alert")).toContainText("Turn on Keep offline", {
				timeout: 30_000,
			});
			await page.screenshot({ path: test.info().outputPath("no-ranges.png") });
		});

		test("without the connection on this device it says so", async ({ page }) => {
			const comic = smallComic();
			await serveBucket(page, readFileSync(comic.path));
			const { bookId } = await importAndOpen(page, comic, true);
			await moveToStorage(page, bookId);
			await expect(drawnPage(page)).toBeVisible({ timeout: 30_000 });
			// A reload empties the dev build's in-memory secure store: the connection is gone here.
			await page.reload();
			await expect(page.getByText("In your storage, not connected here")).toBeVisible({
				timeout: 30_000,
			});
			await expect(page.getByRole("link", { name: "Your storage" })).toBeVisible();
			await page.screenshot({ path: test.info().outputPath("not-connected.png") });
		});
	});
}
