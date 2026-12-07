import { readFileSync } from "node:fs";
import { expect, type Page, type Route, test } from "@playwright/test";
import { streamComic } from "./helpers/page-book-fixtures";
import { importAndOpen } from "./helpers/page-view-perf";

/**
 * LESE-393: a comic streamed from storage in Scroll, each read slow. Its first
 * page is a wide cover, the rest tall pages: a page not loaded yet stands at the
 * tall pages' height, so a fling moves as many pages as their height allows, the
 * page it lands on stays put when the sizes arrive, and it loads before the
 * pages the fling passed.
 */
test.use({ viewport: { width: 412, height: 915 } });

const BUCKET = "https://s3.mock.test/bucket/";
const PATH = "comics/stream-comic.cbz";
const READ_DELAY_MS = 1500;
const FLING_PX = 6000;
const WHEEL_PX = 600;
/** A tall page of the fixture (600 x 1500) at 412 px wide. */
const PAGE_PX = 1030;

function serveSlowBucket(page: Page, file: Buffer) {
	const reads = { count: 0 };
	const cors = {
		"access-control-allow-origin": "*",
		"access-control-allow-headers": "*",
		"access-control-expose-headers": "content-range, content-length",
	};
	return page
		.route(`${BUCKET}**`, async (route: Route) => {
			const request = route.request();
			if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
			const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range ?? "");
			if (request.method() === "HEAD" || !range)
				return route.fulfill({
					status: 200,
					headers: { ...cors, "content-length": `${file.length}` },
				});
			reads.count++;
			const start = Number(range[1]);
			const end = Math.min(Number(range[2]), file.length - 1);
			await new Promise((resolve) => setTimeout(resolve, READ_DELAY_MS));
			await route
				.fulfill({
					status: 206,
					headers: { ...cors, "content-range": `bytes ${start}-${end}/${file.length}` },
					body: file.subarray(start, end + 1),
				})
				.catch(() => {});
		})
		.then(() => reads);
}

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

const strip = (page: Page) => page.getByTestId("reader-strip");
const stripPage = async (page: Page) => Number(await strip(page).getAttribute("data-page"));
const pageView = (page: Page, number: number) =>
	page.locator(`[data-testid="page-view-page"][aria-label="Page ${number} of 60"]`);

/** A wheel scroll runs on for a few frames: waits until the strip stops moving. */
async function settled(page: Page) {
	let last = -1;
	await expect
		.poll(
			async () => {
				const top = await strip(page).evaluate((el) => el.scrollTop);
				const isSame = top === last;
				last = top;
				return isSame;
			},
			{ intervals: [100] },
		)
		.toBe(true);
}

test("a fling over unloaded streamed pages moves as far as their real height allows and lands first", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const comic = streamComic();
	const reads = await serveSlowBucket(page, readFileSync(comic.path));
	const { bookId } = await importAndOpen(page, comic, true);
	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "scroll"),
		bookId,
	);
	await moveToStorage(page, bookId);
	await goTo(page, "/tabs/library/book/$id", bookId);
	await goTo(page, "/tabs/reader/$id", bookId);
	await expect(pageView(page, 1)).toHaveAttribute("data-status", "drawn", { timeout: 30_000 });
	await expect(pageView(page, 2)).toHaveAttribute("data-status", "drawn", { timeout: 30_000 });
	expect(Math.round((await pageView(page, 2).boundingBox())?.height ?? 0)).toBe(PAGE_PX);

	const box = await strip(page).boundingBox();
	if (!box) throw new Error("no strip");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	const mostPerFling = Math.ceil(FLING_PX / PAGE_PX) + 1;
	const fewestPerFling = Math.floor(FLING_PX / PAGE_PX) - 1;
	for (let fling = 0; fling < 3; fling++) {
		const from = await stripPage(page);
		for (let moved = 0; moved < FLING_PX; moved += WHEEL_PX) await page.mouse.wheel(0, WHEEL_PX);
		await settled(page);
		const landed = await stripPage(page);
		const readsBefore = reads.count;
		await expect(pageView(page, landed)).toHaveAttribute("data-status", "drawn", {
			timeout: 30_000,
		});
		expect(landed - from, `fling ${fling + 1} from page ${from}`).toBeLessThanOrEqual(mostPerFling);
		expect(landed - from, `fling ${fling + 1} from page ${from}`).toBeGreaterThanOrEqual(
			fewestPerFling,
		);
		expect(
			reads.count - readsBefore,
			"the pages the fling passed are not read ahead of the page it landed on",
		).toBeLessThanOrEqual(12);
		expect(await stripPage(page), "the page landed on stays when its size arrives").toBe(landed);
	}
});
