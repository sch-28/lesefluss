import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, bigBookFixture } from "./helpers/big-book";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * The reader on wide windows (LESE-296): Columns and Text width set the page
 * layout's columns and the scroll layout's one column from 600 px, the bars
 * span the window, and a phone stays as it was. Expected numbers follow the
 * plan at the default 16 px text and 20 px margin.
 */

const HEIGHT = 900;
const COLUMNS = ["Auto", "1", "2", "3"] as const;
const TEXT_WIDTHS = ["Narrow", "Medium", "Wide", "Full"] as const;
type Columns = (typeof COLUMNS)[number];
type TextWidth = (typeof TEXT_WIDTHS)[number];

const CAP_PX: Record<TextWidth, number> = {
	Narrow: 480,
	Medium: 576,
	Wide: 704,
	Full: Number.POSITIVE_INFINITY,
};

/** The page layout's column count and width the plan gives for a window. */
function expectedPage(windowPx: number, columns: Columns, textWidth: TextWidth) {
	if (windowPx < 600) return { count: 1, width: Math.min(windowPx, 700) - 40 };
	const fill = (n: number) => (windowPx - 2 * (n > 1 ? 48 : 20) - (n - 1) * 64) / n;
	let n = columns === "Auto" ? 3 : Number(columns);
	const min = columns === "Auto" ? 416 : 320;
	while (n > 1 && fill(n) < min) n--;
	return { count: n, width: Math.floor(Math.min(CAP_PX[textWidth], fill(n))) };
}

async function openWide(page: Page, width: number, layout: "scroll" | "page") {
	await page.setViewportSize({ width, height: HEIGHT });
	await seedFixture(page, bigBookFixture({ paragraphCount: 200 }), "big.epub");
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	if (layout === "page") await reader.setPaginationStyle(page, "page");
	await reader.blurFocusedControl(page);
}

/** Picks a value in Aa's Layout view, the way a reader does on a wide window. */
async function pick(page: Page, group: "Columns" | "Text width", label: string) {
	const popover = page.locator(".appearance-popover-content");
	// The popover can miss its first click under full-suite load (LESE-147), as in setPaginationStyle.
	await expect(async () => {
		if ((await popover.count()) === 0) await reader.openAppearance(page);
		await popover.locator("button[data-appearance-row=layout]").click({ timeout: 2_000 });
	}).toPass({ timeout: 15_000 });
	const radio = popover
		.getByRole("radiogroup", { name: group, exact: true })
		.or(popover.getByRole("group", { name: group, exact: true }))
		.getByRole("radio", { name: label, exact: true });
	await radio.click();
	await expect(radio).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);
	await reader.blurFocusedControl(page);
}

type Measured = { count: number; columnWidth: number; left: number; right: number };

/** The shown chunk's columns and the text block's distance to each window edge. */
function measurePage(page: Page): Promise<Measured> {
	return page.evaluate(() => {
		const clip = document.querySelector<HTMLElement>(".lf-pages-clip");
		const chunk = [...document.querySelectorAll<HTMLElement>(".lf-pages-clip .lf-chunk")].find(
			(c) => !c.closest("[hidden]") && c.offsetParent !== null,
		);
		if (!clip || !chunk) throw new Error("no page view");
		const style = getComputedStyle(chunk);
		const count = Number(chunk.style.columnCount || 1);
		const gap = Number.parseFloat(style.columnGap) || 0;
		const block = Number.parseFloat(chunk.style.width);
		const box = clip.getBoundingClientRect();
		return {
			count,
			columnWidth: Math.round((block - (count - 1) * gap) / count),
			left: Math.round(box.left),
			right: Math.round(window.innerWidth - box.left - block),
		};
	});
}

function measureScroll(page: Page): Promise<{ width: number; left: number; right: number }> {
	return page.evaluate(() => {
		const column = document.querySelector<HTMLElement>(".lf-scroll .lf-reader");
		if (!column) throw new Error("no scroll column");
		const box = column.getBoundingClientRect();
		const pad = Number.parseFloat(getComputedStyle(column).paddingLeft) || 0;
		return {
			width: Math.round(box.width - 2 * pad),
			left: Math.round(box.left + pad),
			right: Math.round(window.innerWidth - box.right + pad),
		};
	});
}

/** From the header's first control to its last: the sticky shell spans the window even when its row is capped. */
async function barWidths(page: Page) {
	await reader.showProgressBar(page);
	const header = await page.evaluate(() => {
		const buttons = [...document.querySelectorAll("header button")]
			.map((b) => b.getBoundingClientRect())
			.filter((r) => r.width > 0);
		if (buttons.length === 0) return 0;
		return Math.max(...buttons.map((r) => r.right)) - Math.min(...buttons.map((r) => r.left));
	});
	const band = await page.getByTestId("reader-scrub-bar").boundingBox();
	return { header: Math.round(header), bar: Math.round(band?.width ?? 0) };
}

async function pageCase(page: Page, width: number) {
	await openWide(page, width, "page");
	const isWide = width >= 600;
	if (isWide) {
		await reader.turnPages(page, 2);
		await reader.waitPositionQuiet(page);
	}
	const kept = await reader.pageModeFirstVisibleWord(page);
	const seen: string[] = [];
	const check = async (columns: Columns, textWidth: TextWidth) => {
		const want = expectedPage(width, columns, textWidth);
		await expect
			.poll(() => measurePage(page).then((m) => [m.count, m.columnWidth]))
			.toEqual([want.count, want.width]);
		const m = await measurePage(page);
		expect(Math.abs(m.left - m.right), "the block is centred").toBeLessThanOrEqual(2);
		await reader.expectWordVisibleInPage(page, kept);
		seen.push(`${columns}/${textWidth}: ${m.count} x ${m.columnWidth}, margins ${m.left}`);
	};

	await check("Auto", "Medium");
	if (isWide) {
		await reader.expectNoSaveDuring(page, async () => {
			for (const columns of ["3", "2", "1", "Auto"] as const) {
				await pick(page, "Columns", columns);
				await check(columns, "Medium");
			}
			for (const textWidth of ["Narrow", "Wide", "Full", "Medium"] as const) {
				await pick(page, "Text width", textWidth);
				await check("Auto", textWidth);
			}
		});
		expect(await reader.lastSavedWord(page), "the saved word is unchanged").toBe(kept);
	} else {
		await reader.openAppearance(page);
		const popover = page.locator(".appearance-popover-content");
		await expect(popover.locator("button[data-appearance-row=layout]")).toHaveCount(0);
		await expect(popover.getByRole("radio", { name: "Auto", exact: true })).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(popover).toHaveCount(0);
		await reader.blurFocusedControl(page);
	}
	const bars = await barWidths(page);
	if (isWide) {
		expect(bars.header, "the header's controls span the window").toBeGreaterThanOrEqual(width - 80);
		expect(bars.bar, "the bottom band spans the window").toBeGreaterThanOrEqual(width - 40);
	}
	console.log(`${width} page: ${seen.join("; ")}; header ${bars.header}, bar ${bars.bar}`);
}

async function scrollCase(page: Page, width: number) {
	await openWide(page, width, "scroll");
	await reader.wheel(page, 3 * HEIGHT);
	await reader.waitPositionQuiet(page);
	const top = await reader.scrollModeTopWord(page);
	expect(top, "the kept word is past the book's start").toBeGreaterThan(100);
	const seen: string[] = [];
	const widths = width >= 600 ? TEXT_WIDTHS : (["Medium"] as const);
	await reader.expectNoSaveDuring(page, async () => {
		for (const textWidth of [...widths.filter((w) => w !== "Medium"), "Medium" as const]) {
			if (width >= 600) await pick(page, "Text width", textWidth);
			const want = width < 600 ? 350 : Math.floor(Math.min(CAP_PX[textWidth], width - 40));
			await expect.poll(() => measureScroll(page).then((m) => m.width)).toBe(want);
			const m = await measureScroll(page);
			expect(Math.abs(m.left - m.right), "the column is centred").toBeLessThanOrEqual(2);
			await expect.poll(() => reader.isWordInView(page, top)).toBe(true);
			seen.push(`${textWidth}: ${m.width}`);
		}
	});
	const bars = await barWidths(page);
	if (width >= 600) {
		expect(bars.header).toBeGreaterThanOrEqual(width - 80);
		expect(bars.bar).toBeGreaterThanOrEqual(width - 40);
	}
	console.log(`${width} scroll: ${seen.join("; ")}; header ${bars.header}, bar ${bars.bar}`);
}

for (const width of [1280, 1920, 2560]) {
	test(`N1c: page layout at ${width} px: every Columns and Text width pick lays out as planned, keeps the word and saves nothing`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await pageCase(page, width);
	});

	test(`N1c: scroll layout at ${width} px: one centred column per Text width, the word kept, nothing saved`, async ({
		page,
	}) => {
		await scrollCase(page, width);
	});
}

test("phone guard: at 390 px the page layout is one column and Aa offers no Columns or Text width", async ({
	page,
}) => pageCase(page, 390));

test("phone guard: at 390 px the scroll column is today's", async ({ page }) =>
	scrollCase(page, 390));
