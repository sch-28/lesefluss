import { readFileSync } from "node:fs";
import { expect, type Page, type Route, test } from "@playwright/test";
import { smallComic } from "./helpers/page-book-fixtures";
import { importAndOpen } from "./helpers/page-view-perf";
import { resetStorage } from "./helpers/seed";

/**
 * LESE-270.5 / 270.6: Book details names a storage book's file location, and a
 * watched folder adds its new files. The bucket is a route in the page; the
 * connection lives in the dev build's in-memory secure store, so nothing reloads.
 */
const HOST = "https://s3.mock.test";
const FOLDER = "part-7/";

type Bucket = { methods: string[]; files: Map<string, Buffer> };

const listing = (prefix: string, files: Map<string, Buffer>) => {
	const keys = [...files.keys()];
	const contents = keys
		.filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
		.map((key) => `<Contents><Key>${key}</Key><Size>${files.get(key)?.length}</Size></Contents>`);
	const folders = [
		...new Set(
			keys
				.filter((key) => key.startsWith(prefix) && key.slice(prefix.length).includes("/"))
				.map((key) => `${prefix}${key.slice(prefix.length).split("/")[0]}/`),
		),
	].map((folder) => `<CommonPrefixes><Prefix>${folder}</Prefix></CommonPrefixes>`);
	return `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>bucket</Name><Prefix>${prefix}</Prefix><IsTruncated>false</IsTruncated>${contents.join("")}${folders.join("")}</ListBucketResult>`;
};

async function serveBucket(page: Page, files: Map<string, Buffer>): Promise<Bucket> {
	const bucket: Bucket = { methods: [], files };
	const cors = {
		"access-control-allow-origin": "*",
		"access-control-allow-headers": "*",
		"access-control-expose-headers": "content-range, content-length",
	};
	await page.route(/^https:\/\/s3\.mock\.test\//, async (route: Route) => {
		const request = route.request();
		if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
		bucket.methods.push(request.method());
		const url = new URL(request.url());
		if (url.searchParams.get("list-type") === "2")
			return route.fulfill({
				status: 200,
				headers: { ...cors, "content-type": "application/xml" },
				body: listing(url.searchParams.get("prefix") ?? "", files),
			});
		const file = files.get(decodeURIComponent(url.pathname.replace(/^\/bucket\//, "")));
		if (!file) return route.fulfill({ status: 404, headers: cors });
		const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range ?? "");
		if (range) {
			const start = Number(range[1]);
			const end = Math.min(Number(range[2]), file.length - 1);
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
		return route.fulfill({ status: 200, headers: cors, body: file });
	});
	return bucket;
}

const connect = (page: Page) =>
	page.evaluate(async (endpoint) => {
		const load = (module: string) => import(/* @vite-ignore */ module);
		const connections = await load("/services/connectors/connections.ts");
		const row = await connections.saveConnection({
			label: "Test bucket",
			config: {
				kind: "s3",
				endpoint,
				region: "auto",
				bucket: "bucket",
				prefix: "",
				pathStyle: true,
				accessKeyId: "TESTKEY",
				secretAccessKey: "TESTSECRET",
				plainHttpConfirmed: false,
			},
		});
		await (await load("/services/query-client.ts")).queryClient.invalidateQueries();
		return row.id as string;
	}, HOST);

const goTo = (page: Page, to: string, params: Record<string, string>, search?: object) =>
	page.evaluate(
		async ({ to, params, search, routerModule }) => {
			const { router } = await import(/* @vite-ignore */ routerModule);
			await router.navigate({ to, params, search });
		},
		{ to, params, search, routerModule: "/router.tsx" },
	);

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
]) {
	test.describe(`the user's storage at ${viewport.width}px`, () => {
		test.use({ viewport });

		test("Book details names a storage book's file location", async ({ page }) => {
			const comic = smallComic();
			const path = `${FOLDER}small-comic.cbz`;
			const bucket = await serveBucket(page, new Map([[path, readFileSync(comic.path)]]));
			const { bookId } = await importAndOpen(page, comic, true);
			const connectionId = await connect(page);
			await page.evaluate(
				async ({ bookId, connectionId, path }) => {
					const load = (module: string) => import(/* @vite-ignore */ module);
					const books = await load("/services/db/queries/books.ts");
					await books.updateBook(bookId, { sourceConnectorId: connectionId, sourcePath: path });
					await (await load("/services/connectors/streamed-book.ts")).stopKeepingOffline(bookId);
				},
				{ bookId, connectionId, path },
			);
			await goTo(page, "/tabs/library/book/$id", { id: bookId });
			const row = page.getByTestId("file-location");
			await expect(row).toContainText("File location");
			await expect(row.getByRole("radio", { name: /Your storage · Test bucket/ })).toBeChecked();
			await expect(row).toContainText("Reads from your storage. Uses no sync space.");
			await expect(row).toContainText("to keep a copy in Lesefluss storage too.");
			await page.screenshot({ path: test.info().outputPath("file-location.png"), fullPage: true });
			expect(bucket.methods.every((m) => m === "GET" || m === "HEAD")).toBe(true);
		});

		test("a folder imported with Watch on is watched, and its edit form stops it, books kept (LESE-371)", async ({
			page,
		}) => {
			const comic = smallComic();
			const files = new Map([[`${FOLDER}one.cbz`, readFileSync(comic.path)]]);
			const bucket = await serveBucket(page, files);
			await resetStorage(page);
			await page.goto("/tabs/library");
			await expect(page.getByRole("button", { name: "Add book" })).toBeVisible({
				timeout: 30_000,
			});
			const connectionId = await connect(page);
			await goTo(page, "/tabs/library/storage", {}, { connection: connectionId });
			await page.getByText("part-7", { exact: true }).first().click();
			await expect(page.getByTestId("watch-folder")).toHaveCount(0);

			await page.getByRole("button", { name: "Import folder", exact: true }).click();
			const sheet = page.getByTestId("storage-import-sheet");
			await expect(sheet.getByLabel("Name")).toHaveValue("part-7");
			const watch = sheet.getByRole("switch");
			await expect(watch).not.toBeChecked();
			await watch.click();
			await expect(watch).toBeChecked();
			await page.screenshot({ path: test.info().outputPath("import-sheet-watch.png") });
			await sheet.getByRole("button", { name: "Import 1 book" }).click();

			const watchedId = () =>
				page.evaluate(async () => {
					const load = (module: string) => import(/* @vite-ignore */ module);
					const { getCollections } = await load("/services/db/queries/collections.ts");
					const watched = (await getCollections()).find(
						(c: { watched: boolean; bookCount: number }) => c.watched && c.bookCount === 1,
					);
					return (watched?.id as string | undefined) ?? null;
				});
			await expect.poll(watchedId, { timeout: 60_000 }).not.toBeNull();
			const collectionId = (await watchedId()) as string;

			await goTo(page, "/tabs/library/collections/$id/edit", { id: collectionId });
			const toggle = page.getByRole("switch", { name: "Watch its folder" });
			await expect(toggle).toBeChecked();
			await toggle.click();
			await page.getByRole("button", { name: "Save" }).click();
			await expect
				.poll(() =>
					page.evaluate(async (id) => {
						const load = (module: string) => import(/* @vite-ignore */ module);
						const { getCollections } = await load("/services/db/queries/collections.ts");
						const found = (await getCollections()).find((c: { id: string }) => c.id === id);
						return found ? { watched: found.watched, books: found.bookCount } : null;
					}, collectionId),
				)
				.toEqual({ watched: false, books: 1 });
			await page.screenshot({ path: test.info().outputPath("library-after.png") });
			expect(bucket.methods.every((m) => m === "GET" || m === "HEAD")).toBe(true);
		});
	});
}
