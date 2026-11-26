import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { DEFAULT_SETTINGS, timeLeftWpm } from "@lesefluss/core";
import { expect, type Page, test } from "@playwright/test";
import { minutesLeft } from "../src/pages/reader/time-left";
import { formatReadingTime } from "../src/utils/reading-time";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const CHAPTER_WORDS = 3000;
const words = (tag: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

async function openOnNewReader(page: Page, newReader = true) {
	await resetStorage(page);
	const title = "Harbour Book";
	const buffer = await buildEpubBuffer({
		title,
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				body: `<p>Read about the lighthouse now. ${words("alpha", CHAPTER_WORDS - 5)}</p>`,
			},
			{ id: "c2", href: "c2.xhtml", title: "Two", body: `<p>${words("omega", CHAPTER_WORDS)}</p>` },
		],
	});
	await importEpubViaFilePicker(page, { buffer, fileName: "harbour.epub", title });
	await page.evaluate((on) => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", on ? "1" : "0");
	}, newReader);
	await openBookFromLibrary(page, title);
	if (newReader)
		await expect(page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible();
}

async function positionMark(page: Page) {
	const row = await reader.savedRow(page, reader.bookIdFromUrl(page));
	return { word: row?.wordPosition ?? null, saves: await reader.saveRequestCount(page) };
}

/** Selects `word` with a mouse drag across it, the reader's own selection (LESE-274); returns its box's centre and edges. */
async function selectWord(page: Page, word: string) {
	const box = await page.evaluate((word) => {
		const host = document.querySelector("[data-testid=labs-reader-text]");
		const walker = document.createTreeWalker(host as Node, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent?.search(new RegExp(`\\b${word}\\b`)) ?? -1;
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + word.length);
			const r = range.getBoundingClientRect();
			return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
		}
		throw new Error(`no "${word}" in the reader`);
	}, word);
	const y = (box.top + box.bottom) / 2;
	await page.mouse.move(box.left + 1, y);
	await page.mouse.down();
	await page.mouse.move(box.right - 1, y, { steps: 4 });
	await page.mouse.up();
	return { x: (box.left + box.right) / 2, y, top: box.top, bottom: box.bottom };
}

/** Ends the selection as Escape on the book does. */
const clearSelection = (page: Page) =>
	page
		.locator("[data-testid=labs-reader-text]")
		.dispatchEvent("keydown", { key: "Escape", bubbles: true });

async function highlight(page: Page, word: string) {
	const at = await selectWord(page, word);
	await page.getByRole("button", { name: "Highlight", exact: true }).click();
	await expect(page.getByRole("toolbar", { name: "Highlight" })).toBeVisible();
	await clearSelection(page);
	await expect(page.getByRole("toolbar")).toHaveCount(0);
	return at;
}

test("a highlight tap opens its colours, note and delete, and saves no position", async ({
	page,
}) => {
	await openOnNewReader(page);
	const at = await highlight(page, "lighthouse");
	const before = await positionMark(page);
	await page.mouse.click(at.x, at.y);
	const actions = page.getByRole("toolbar", { name: "Highlight" });
	await expect(actions).toBeVisible();
	await expect(actions.getByRole("button", { name: "Highlight blue" })).toBeVisible();
	await expect(actions.getByRole("button", { name: "Note", exact: true })).toBeVisible();
	await expect(actions.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
	await reader.waitPositionQuiet(page, 1000);
	expect(await positionMark(page)).toEqual(before);
});

const paintedHighlightRanges = (page: Page) =>
	page.evaluate(() => {
		let ranges = 0;
		CSS.highlights.forEach((set, name) => {
			if (name.includes("highlight")) ranges += set.size;
		});
		return ranges;
	});

test("a highlight deleted from its actions is painted no more and opens no actions", async ({
	page,
}) => {
	await openOnNewReader(page);
	const at = await highlight(page, "lighthouse");
	await expect.poll(() => paintedHighlightRanges(page)).toBeGreaterThan(0);

	await page.mouse.click(at.x, at.y);
	const actions = page.getByRole("toolbar", { name: "Highlight" });
	await actions.getByRole("button", { name: "Delete", exact: true }).click();
	await expect(actions).toHaveCount(0);
	await expect.poll(() => paintedHighlightRanges(page)).toBe(0);

	const saves = await reader.saveRequestCount(page);
	await page.mouse.click(at.x, at.y);
	await expect
		.poll(() => reader.saveRequestCount(page), { message: "the tap is a plain word tap again" })
		.toBeGreaterThan(saves);
	await expect(actions).toHaveCount(0);
});

test("N9: the selection toolbar, the dictionary and a note sheet open and close and save no position", async ({
	page,
}) => {
	await page.route(
		(url) => url.pathname.endsWith("/dictionary"),
		(route) => route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
	);
	await openOnNewReader(page);
	await reader.waitPositionQuiet(page, 1000);
	const before = await positionMark(page);
	const sheet = page.getByRole("dialog");

	await selectWord(page, "lighthouse");
	await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
	await page.getByRole("button", { name: "Look up", exact: true }).click();
	await expect(sheet).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(sheet).toHaveCount(0);
	await reader.waitPositionQuiet(page, 1000);
	expect(await positionMark(page), "the dictionary saved nothing").toEqual(before);

	await selectWord(page, "lighthouse");
	await page.getByRole("button", { name: "Note", exact: true }).click();
	await expect(sheet).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(sheet).toHaveCount(0);
	await clearSelection(page);
	await expect(page.getByRole("toolbar")).toHaveCount(0);

	await reader.waitPositionQuiet(page, 1000);
	expect(await positionMark(page), "the note sheet saved nothing").toEqual(before);
});

/** The first `alphaN` word shown in the right third of the page: a tap there turns forward. */
const rightZoneWord = (page: Page) =>
	page.locator("[data-testid=labs-reader-text]").evaluate((host) => {
		const zone = host.getBoundingClientRect();
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const m of node.textContent?.matchAll(/alpha\d+/g) ?? []) {
				const range = document.createRange();
				range.setStart(node, m.index);
				range.setEnd(node, m.index + m[0].length);
				const r = range.getBoundingClientRect();
				if (
					r.left > zone.left + (zone.width * 2) / 3 &&
					r.right < zone.right &&
					r.bottom < zone.bottom
				)
					return m[0];
			}
		}
		throw new Error("no word in the right tap zone");
	});

test("in the page layout a highlight in the right tap zone opens its actions instead of turning", async ({
	page,
}) => {
	await openOnNewReader(page);
	await page.getByRole("button", { name: "Appearance", exact: true }).click();
	await page
		.locator(".appearance-popover-content")
		.getByRole("group", { name: "Layout", exact: true })
		.getByRole("radio", { name: "Page", exact: true })
		.click();
	await page.keyboard.press("Escape");
	// The selecting drag below is a real mouse drag, which the closing popover would catch.
	await expect(page.locator(".appearance-popover-content")).toBeHidden();
	const text = page.locator("[data-testid=labs-reader-text][data-layout=page]");
	await expect(text).toBeVisible();
	const word = await rightZoneWord(page);
	const at = await highlight(page, word);
	const before = await positionMark(page);
	await page.mouse.click(at.x, at.y);
	await expect(page.getByRole("toolbar", { name: "Highlight" })).toBeVisible();
	await reader.waitPositionQuiet(page, 1000);
	expect(await positionMark(page)).toEqual(before);
	expect(await rightZoneWord(page)).toBe(word);
});

test("a glossary entry added from a selection shows its badge at once, and a badge tap opens it", async ({
	page,
}) => {
	await openOnNewReader(page);
	await selectWord(page, "lighthouse");
	await page.getByRole("button", { name: "Glossary", exact: true }).click();
	const entry = page.getByRole("dialog").filter({ hasText: "Glossary entry" });
	await expect(entry).toBeVisible();
	await expect(entry.getByRole("button", { name: "lighthouse" })).toBeVisible();
	const badge = page.locator("[data-testid=labs-reader-text] .lf-badge");
	await expect(badge).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(entry).toHaveCount(0);
	await clearSelection(page);

	const box = await badge.boundingBox();
	if (!box) throw new Error("no glossary badge");
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await expect(entry).toBeVisible();
	await reader.deleteGlossaryFromEditor(page);
	await expect(badge).toHaveCount(0);
});

test("the footer shows the book's and the chapter's time left by the classic reader's formula", async ({
	page,
}) => {
	const footer = page.locator(".reader-progress-bar:not(.reader-progress-bar--collapsed)");
	await openOnNewReader(page, false);
	// The classic reader's bar shows once a tap on the text expands it.
	await expect(page.getByText("alpha40", { exact: true })).toBeVisible();
	await expect(async () => {
		if (!(await footer.isVisible())) await page.getByText("alpha40", { exact: true }).click();
		await expect(footer.locator(".reader-progress-chapter-time")).toBeVisible({ timeout: 1000 });
	}).toPass({ timeout: 10_000 });
	const classicHeight = (await footer.boundingBox())?.height ?? 0;
	await openOnNewReader(page);
	const height = (await footer.boundingBox())?.height ?? 0;
	expect(height).toBeLessThanOrEqual(classicHeight);
	await page.getByRole("button", { name: "Bookmark", exact: true }).click();
	await expect(footer.locator(".reader-bookmark-tick")).toHaveCount(1);
	expect((await footer.boundingBox())?.height).toBe(height);
	// The importer's chapter headings add a few words; the minute rounding absorbs them.
	const total = 2 * CHAPTER_WORDS;
	const wpm = timeLeftWpm(undefined, "", "scroll", DEFAULT_SETTINGS.WPM);
	const left = minutesLeft(0, total, [{ startWord: 0 }, { startWord: CHAPTER_WORDS }], 0, wpm);
	await expect(page.locator(".reader-progress-label > span").first()).toHaveText(
		`0% · ${formatReadingTime(left.book)} left`,
	);
	await expect(page.getByTestId("labs-chapter-time")).toHaveText(
		`One · ${formatReadingTime(left.chapter ?? 0)} left`,
	);
});

/** Selects the first `alphaN` word on a line starting at or below half the viewport; returns the selection's and the toolbar's box. */
async function selectMiddleWord(page: Page) {
	const word = await page.locator("[data-testid=labs-reader-text]").evaluate((host) => {
		const floor = window.innerHeight / 2;
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const m of node.textContent?.matchAll(/alpha\d+/g) ?? []) {
				const range = document.createRange();
				range.setStart(node, m.index);
				range.setEnd(node, m.index + m[0].length);
				if (range.getBoundingClientRect().top >= floor) return m[0];
			}
		}
		throw new Error("no middle word in the viewport");
	});
	const sel = await selectWord(page, word);
	await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
	const bar = await page.locator(".selection-toolbar").boundingBox();
	if (!bar) throw new Error("no toolbar");
	return {
		sel: { top: sel.top, bottom: sel.bottom },
		bar: { top: bar.y, bottom: bar.y + bar.height },
	};
}

test("on desktop the selection toolbar sits above the selected line", async ({ page }) => {
	await openOnNewReader(page);
	const { sel, bar } = await selectMiddleWord(page);
	expect(bar.bottom).toBeLessThanOrEqual(sel.top);
});

test.describe("at a phone width with an Android user agent", () => {
	test.use({
		userAgent:
			"Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
		viewport: { width: 412, height: 867 },
	});

	test("the selection toolbar sits above the selection as in the classic reader, and saves no position", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await reader.waitPositionQuiet(page, 1000);
		const before = await positionMark(page);

		const { sel, bar } = await selectMiddleWord(page);
		expect(bar.bottom).toBeLessThanOrEqual(sel.top);

		await clearSelection(page);
		await expect(page.getByRole("toolbar")).toHaveCount(0);
		await reader.waitPositionQuiet(page, 1000);
		expect(await positionMark(page), "selecting saved nothing").toEqual(before);
	});
});
