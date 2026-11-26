import { expect, type Page, test } from "@playwright/test";
import { PAGE_VIEW_OPEN_MARK } from "../src/reader/pages/page-view-mark";
import { imageHeavyPdf, type LargePdf, textPdfAtCap } from "./helpers/large-pdfs";
import { resetStorage } from "./helpers/seed";
import { PHONE } from "./position/fixtures";
import { atMost, type Metric, measured } from "./release-gate/metrics";

/**
 * LESE-262.26: page view on large PDFs, against the budgets in thresholds.json.
 * Runs on the dev server like the other renderer specs, so its times are an
 * upper bound of a production build's.
 */
test.use({ viewport: PHONE });

const TURNS = 50;
const TURN_GAP_MS = 60;
const RANGE_READS = 100;
const RANGE_BATCHES = 5;
const RANGE_BYTES = 64 * 1024;

type PerfWindow = Window & {
	__lesefluss_e2e_rangeReadMs(
		bookId: string,
		reads: number,
		length: number,
		end: "head" | "tail",
	): Promise<number>;
	__longestTask?: number;
	__firstDrawnAt?: number;
};

const shownPage = (page: Page) => page.getByTestId("page-view-page");

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

/** Judged here as well as by the gate, so a miss fails the test with the budget's name. */
function within(metric: Metric, label: string, value: number) {
	measured(metric, 1, value);
	expect(
		value,
		`${label}: ${value.toFixed(1)} over budget ${atMost(metric, 1)}`,
	).toBeLessThanOrEqual(atMost(metric, 1));
}

async function importLarge(page: Page, pdf: LargePdf): Promise<{ bookId: string; ms: number }> {
	await resetStorage(page);
	await page.goto("/tabs/library");
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await page.getByRole("button", { name: "Add book" }).click();
	const chooser = page.waitForEvent("filechooser");
	await page
		.getByRole("menuitem", { name: /^Import file/ })
		.or(page.getByRole("button", { name: /^Import file/ }))
		.click();
	const start = Date.now();
	await (await chooser).setFiles(pdf.path);
	await page.getByRole("button", { name: "Add to library" }).click({ timeout: 180_000 });
	const card = page.locator(`[data-book-title="${pdf.title}"]`);
	await expect(card).toHaveCount(1, { timeout: 180_000 });
	const ms = Date.now() - start;
	await card.first().click();
	await page.waitForURL(/\/tabs\/reader\//);
	return { bookId: new URL(page.url()).pathname.split("/").at(-1) ?? "", ms };
}

/**
 * From the page view's dev mark (its open starts) until page 1 is drawn, so the
 * app's own boot on a full load does not count.
 */
async function timeFirstPage(page: Page, bookId: string, pageCount: number): Promise<number> {
	await page.addInitScript((label) => {
		const observer = new MutationObserver(() => {
			const drawn = document.querySelector(
				`[data-testid="page-view-page"][data-status="drawn"][aria-label="${label}"]`,
			);
			if (!drawn) return;
			(window as unknown as PerfWindow).__firstDrawnAt = performance.now();
			observer.disconnect();
		});
		observer.observe(document, { subtree: true, childList: true, attributes: true });
	}, `Page 1 of ${pageCount}`);
	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view: "pages" })),
		bookId,
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 60_000 });
	return page.evaluate((mark) => {
		const opened = performance.getEntriesByName(mark).at(-1);
		const drawnAt = (window as unknown as PerfWindow).__firstDrawnAt;
		if (!opened || drawnAt === undefined) throw new Error("no open mark or no drawn page 1");
		return drawnAt - opened.startTime;
	}, PAGE_VIEW_OPEN_MARK);
}

/** Ms per read, the median over a few batches: a single batch still catches the odd slow disk read. */
async function rangeMs(page: Page, bookId: string, end: "head" | "tail"): Promise<number> {
	const batches: number[] = [];
	for (let i = 0; i < RANGE_BATCHES; i++) {
		batches.push(
			await page.evaluate(
				({ id, reads, bytes, at }) =>
					(window as unknown as PerfWindow).__lesefluss_e2e_rangeReadMs(id, reads, bytes, at),
				{ id: bookId, reads: RANGE_READS, bytes: RANGE_BYTES, at: end },
			),
		);
	}
	return median(batches) / RANGE_READS;
}

/** The slower of the file's two ends, so a regression at either one shows. */
async function slowerEndMs(page: Page, bookId: string): Promise<number> {
	return Math.max(await rangeMs(page, bookId, "head"), await rangeMs(page, bookId, "tail"));
}

async function heapUsed(page: Page): Promise<number> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("HeapProfiler.collectGarbage");
	const { usedSize } = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
	await cdp.detach();
	return usedSize;
}

async function measurePdf(page: Page, pdf: LargePdf) {
	let isRendererLost = false;
	page.on("crash", () => {
		isRendererLost = true;
	});
	try {
		const { bookId, ms: importMs } = await importLarge(page, pdf);
		within("pdfImportMs", "import", importMs);

		within("pdfFirstPageMs", "first page", await timeFirstPage(page, bookId, pdf.pages));

		const rangeAtStart = await slowerEndMs(page, bookId);
		await page.waitForTimeout(1000);
		const heapAtStart = await heapUsed(page);

		await page.evaluate(() => {
			const w = window as unknown as PerfWindow;
			w.__longestTask = 0;
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) {
					w.__longestTask = Math.max(w.__longestTask ?? 0, entry.duration);
				}
			}).observe({ type: "longtask" });
		});
		for (let i = 0; i < TURNS; i++) {
			await page.keyboard.press("ArrowRight");
			await page.waitForTimeout(TURN_GAP_MS);
		}
		await expect(shownPage(page)).toHaveAttribute(
			"aria-label",
			`Page ${TURNS + 1} of ${pdf.pages}`,
		);
		await expect(shownPage(page)).toHaveAttribute("data-status", "drawn", { timeout: 30_000 });
		await page.waitForTimeout(1500);
		const longest = await page.evaluate(() => (window as unknown as PerfWindow).__longestTask ?? 0);
		const canvases = await page.locator("canvas").count();
		const heapAtEnd = await heapUsed(page);
		const rangeAtEnd = await slowerEndMs(page, bookId);

		within("pdfTurnLongTaskMs", "longest task while turning", longest);
		within("pdfLiveCanvases", "live canvases after the turns", canvases);
		within(
			"pdfHeapGrowthPct",
			"heap growth after the turns",
			((heapAtEnd - heapAtStart) / heapAtStart) * 100,
		);
		within("pdfRangeReadMs", "range read of 64 KB (ms)", Math.max(rangeAtStart, rangeAtEnd));
		within("pdfRangeLatencyRatio", "range latency end/start", rangeAtEnd / rangeAtStart);
	} finally {
		measured("pdfRendererLost", 1, isRendererLost ? 1 : 0);
		// Thrown from finally, so it replaces the "Target crashed" of whatever step was running.
		// biome-ignore lint/correctness/noUnsafeFinally: the renderer loss is the failure to report
		if (isRendererLost) throw new Error("renderer lost: over budget no renderer loss");
	}
}

test("image-heavy PDF: first page, range reads, import and memory after fast turns", async ({
	page,
}) => {
	test.setTimeout(300_000);
	await measurePdf(page, imageHeavyPdf());
});

test("text PDF at the cap: first page, range reads, import and memory after fast turns", async ({
	page,
}) => {
	test.setTimeout(300_000);
	await measurePdf(page, textPdfAtCap());
});
