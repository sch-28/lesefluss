import { expect, type Page, test } from "@playwright/test";
import {
	fixedLayoutPictureBook,
	largeComic,
	type PageBookFixture,
	webtoon,
} from "./helpers/page-book-fixtures";
import { collectGarbage, importAndOpen, timeFirstPage } from "./helpers/page-view-perf";
import { PHONE } from "./position/fixtures";
import { atMost, type Metric, measured } from "./release-gate/metrics";

/**
 * LESE-263.8: page view on comics, a webtoon in Scroll and a fixed-layout
 * picture book, against the budgets in thresholds.json. Runs on the dev server
 * like the other renderer specs, so its times are an upper bound of a
 * production build's. CBR has no row: it converts to a CBZ on Android only,
 * which the device checklist measures.
 */
test.use({ viewport: PHONE });

const TURNS = 50;
const TURN_GAP_MS = 60;
const FLING_MS = 30_000;
const FLING_STEP_PX = 600;
const FLING_GAP_MS = 30;

type LiveWindow = Window & {
	__live: {
		canvases: WeakRef<HTMLCanvasElement>[];
		images: WeakRef<HTMLImageElement>[];
		frames: WeakRef<HTMLIFrameElement>[];
	};
	__liveBitmaps: number;
	__longestTask?: number;
};

/**
 * Counts what holds page pixels wherever it is, on screen or kept off it: every
 * canvas made, every page image, every frame and every ImageBitmap not yet closed.
 * Pages free a canvas by sizing it to 0, an image by dropping its blob and a frame
 * by emptying it, so those no longer count.
 */
function installLiveCounters(page: Page) {
	return page.addInitScript(() => {
		const w = window as unknown as LiveWindow;
		w.__live = { canvases: [], images: [], frames: [] };
		w.__liveBitmaps = 0;
		const create = Document.prototype.createElement;
		Document.prototype.createElement = function (this: Document, tag: string, options?: unknown) {
			const element = create.call(this, tag, options as ElementCreationOptions);
			const name = String(tag).toLowerCase();
			if (name === "canvas") w.__live.canvases.push(new WeakRef(element as HTMLCanvasElement));
			if (name === "img") w.__live.images.push(new WeakRef(element as HTMLImageElement));
			if (name === "iframe") w.__live.frames.push(new WeakRef(element as HTMLIFrameElement));
			return element;
		} as typeof Document.prototype.createElement;
		const createBitmap = window.createImageBitmap.bind(window);
		window.createImageBitmap = (async (...args: Parameters<typeof createImageBitmap>) => {
			const bitmap = await createBitmap(...args);
			w.__liveBitmaps++;
			const close = bitmap.close.bind(bitmap);
			let isClosed = false;
			bitmap.close = () => {
				if (!isClosed) w.__liveBitmaps--;
				isClosed = true;
				close();
			};
			return bitmap;
		}) as typeof createImageBitmap;
	});
}

async function liveCounts(page: Page): Promise<{ pixels: number; frames: number }> {
	await collectGarbage(page);
	return page.evaluate(() => {
		const w = window as unknown as LiveWindow;
		const canvases = w.__live.canvases
			.map((ref) => ref.deref())
			.filter((canvas) => canvas && canvas.width * canvas.height > 0).length;
		const images = w.__live.images
			.map((ref) => ref.deref())
			.filter((image) => image?.getAttribute("src")?.startsWith("blob:")).length;
		const frames = w.__live.frames
			.map((ref) => ref.deref())
			.filter((frame) => frame && frame.srcdoc !== "").length;
		return { pixels: canvases + images + w.__liveBitmaps, frames };
	});
}

function watchLongTasks(page: Page) {
	return page.evaluate(() => {
		const w = window as unknown as LiveWindow;
		w.__longestTask = 0;
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				w.__longestTask = Math.max(w.__longestTask ?? 0, entry.duration);
			}
		}).observe({ type: "longtask" });
	});
}

const longestTask = (page: Page) =>
	page.evaluate(() => (window as unknown as LiveWindow).__longestTask ?? 0);

/** Judged here as well as by the gate, so a miss fails the test with the fixture and the budget. */
function within(metric: Metric, fixture: PageBookFixture, label: string, value: number) {
	measured(metric, 1, value);
	expect(
		value,
		`${fixture.title}, ${label}: ${value.toFixed(1)} over budget ${atMost(metric, 1)}`,
	).toBeLessThanOrEqual(atMost(metric, 1));
}

const stripPage = async (page: Page) =>
	Number(await page.getByTestId("reader-strip").getAttribute("data-page"));

/**
 * Wheel scrolls over the strip for FLING_MS, turning at either end, then back to
 * its middle, where it keeps the most pages; the deepest page reached is returned.
 */
async function fling(page: Page, pageCount: number): Promise<number> {
	const strip = page.getByTestId("reader-strip");
	const box = await strip.boundingBox();
	if (!box) throw new Error("no strip to fling");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	const atEnd = () =>
		strip.evaluate((el) => ({
			isBottom: el.scrollTop >= el.scrollHeight - el.clientHeight - 1,
			isTop: el.scrollTop <= 0,
		}));
	let by = FLING_STEP_PX;
	let deepest = 0;
	const start = Date.now();
	while (Date.now() - start < FLING_MS) {
		await page.mouse.wheel(0, by);
		await page.waitForTimeout(FLING_GAP_MS);
		const { isBottom, isTop } = await atEnd();
		if (isBottom) by = -FLING_STEP_PX;
		if (isTop) by = FLING_STEP_PX;
		deepest = Math.max(deepest, await stripPage(page));
	}
	const middle = Math.round(pageCount / 2);
	for (let i = 0; i < 400 && Math.abs((await stripPage(page)) - middle) > 1; i++) {
		await page.mouse.wheel(0, (await stripPage(page)) < middle ? FLING_STEP_PX : -FLING_STEP_PX);
		await page.waitForTimeout(FLING_GAP_MS);
	}
	return deepest;
}

async function measureComic(
	page: Page,
	fixture: PageBookFixture,
	layout: "single" | "scroll",
): Promise<void> {
	let isRendererLost = false;
	page.on("crash", () => {
		isRendererLost = true;
	});
	try {
		// A key's smooth screen scroll is cut short by the next key 60 ms on, so fast keys
		// barely move the strip; with reduced motion each lands at once, as fast turns should.
		if (layout === "scroll") await page.emulateMedia({ reducedMotion: "reduce" });
		const { bookId } = await importAndOpen(page, fixture, true);
		await installLiveCounters(page);
		const firstPageMs = await timeFirstPage(page, bookId, fixture.pages, layout);
		within("comicFirstPageMs", fixture, "first page (ms)", firstPageMs);

		await page.waitForTimeout(1000);
		await watchLongTasks(page);
		for (let i = 0; i < TURNS; i++) {
			await page.keyboard.press("ArrowRight");
			await page.waitForTimeout(TURN_GAP_MS);
		}
		if (layout === "single") {
			const shown = page.getByTestId("page-view-page");
			await expect(shown).toHaveAttribute("aria-label", `Page ${TURNS + 1} of ${fixture.pages}`);
			await expect(shown).toHaveAttribute("data-status", "drawn", { timeout: 30_000 });
		} else {
			await expect.poll(() => stripPage(page)).toBeGreaterThan(TURNS / 4);
		}
		await page.waitForTimeout(1500);
		const afterTurns = await liveCounts(page);
		within(
			"comicLivePixels",
			fixture,
			"live canvases, page images and bitmaps after the turns",
			afterTurns.pixels,
		);
		within("comicLiveFrames", fixture, "live page frames after the turns", afterTurns.frames);
		if (layout === "scroll") {
			const deepest = await fling(page, fixture.pages);
			expect(deepest, `${fixture.title}: the fling reached page ${deepest}`).toBeGreaterThan(
				fixture.pages * 0.9,
			);
			await page.waitForTimeout(1500);
			const afterFling = await liveCounts(page);
			within(
				"comicLivePixels",
				fixture,
				"live canvases, page images and bitmaps after the fling",
				afterFling.pixels,
			);
			within("comicLiveFrames", fixture, "live page frames after the fling", afterFling.frames);
		}
		within("comicTurnLongTaskMs", fixture, "longest task while turning", await longestTask(page));
	} finally {
		measured("comicRendererLost", 1, isRendererLost ? 1 : 0);
		// Thrown from finally, so it replaces the "Target crashed" of whatever step was running.
		// biome-ignore lint/correctness/noUnsafeFinally: the renderer loss is the failure to report
		if (isRendererLost) throw new Error(`${fixture.title}: renderer lost, over budget 0`);
	}
}

test("200-page CBZ of large pages: first page, live pages and long tasks after fast turns", async ({
	page,
}) => {
	test.setTimeout(180_000);
	await measureComic(page, largeComic(), "single");
});

test("webtoon in Scroll: first page, live pages and long tasks after fast turns and a 30 s fling", async ({
	page,
}) => {
	test.setTimeout(180_000);
	await measureComic(page, webtoon(), "scroll");
});

test("fixed-layout picture book: first page, live frames and long tasks after fast turns", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await measureComic(page, fixedLayoutPictureBook(), "single");
});
