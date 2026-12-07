import { expect, type Page, test } from "@playwright/test";
import { imageHeavyPdf, type LargePdf, textPdfAtCap } from "./helpers/large-pdfs";
import { heapUsed, importAndOpen, timeFirstPage } from "./helpers/page-view-perf";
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

async function measurePdf(page: Page, pdf: LargePdf) {
	let isRendererLost = false;
	page.on("crash", () => {
		isRendererLost = true;
	});
	try {
		const { bookId, ms: importMs } = await importAndOpen(page, pdf);
		within("pdfImportMs", "import", importMs);

		within("pdfFirstPageMs", "first page", await timeFirstPage(page, bookId, pdf.pages, "single"));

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
