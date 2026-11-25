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

/** Selects `word` as a long press would, or clears the selection; returns the word's centre. */
async function selectWord(page: Page, word: string) {
	return page.evaluate((word) => {
		const host = document.querySelector("[data-testid=labs-reader-text]");
		const walker = document.createTreeWalker(host as Node, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent?.search(new RegExp(`\\b${word}\\b`)) ?? -1;
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + word.length);
			document.getSelection()?.removeAllRanges();
			document.getSelection()?.addRange(range);
			const r = range.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		}
		throw new Error(`no "${word}" in the reader`);
	}, word);
}

const clearSelection = (page: Page) =>
	page.evaluate(() => document.getSelection()?.removeAllRanges());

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

/**
 * Selects the first `alphaN` word on a line starting at or below half the viewport, or with
 * "last" the last word the reader shows uncovered; returns the selection's and the toolbar's box.
 */
async function selectWordAt(page: Page, where: "middle" | "last") {
	const word = await page.locator("[data-testid=labs-reader-text]").evaluate((host, where) => {
		const floor = window.innerHeight / 2;
		let last: string | null = null;
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const m of node.textContent?.matchAll(/alpha\d+/g) ?? []) {
				const range = document.createRange();
				range.setStart(node, m.index);
				range.setEnd(node, m.index + m[0].length);
				const r = range.getBoundingClientRect();
				if (where === "middle" && r.top >= floor) return m[0];
				if (r.top > window.innerHeight) return last ?? m[0];
				const shown = document.elementFromPoint(r.left + r.width / 2, r.bottom - 2);
				if (shown && host.contains(shown)) last = m[0];
			}
		}
		if (last) return last;
		throw new Error(`no ${where} word in the viewport`);
	}, where);
	await selectWord(page, word);
	const bar = page.getByRole("toolbar", { name: "Selection" });
	await expect(bar).toBeVisible();
	return page.evaluate(() => {
		const sel = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
		const box = document.querySelector(".selection-toolbar")?.getBoundingClientRect();
		if (!sel || !box) throw new Error("no selection or toolbar");
		return {
			sel: { top: sel.top, bottom: sel.bottom },
			bar: { top: box.top, bottom: box.bottom },
			viewportHeight: window.innerHeight,
		};
	});
}

test("on desktop the selection toolbar sits above the selected line", async ({ page }) => {
	await openOnNewReader(page);
	const { sel, bar } = await selectWordAt(page, "middle");
	expect(bar.bottom).toBeLessThanOrEqual(sel.top);
});

test.describe("on Android, where the system selection menu takes the slot above", () => {
	test.use({
		userAgent:
			"Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
		viewport: { width: 412, height: 867 },
	});

	test("the selection toolbar goes below the selection, or over the menu near the bottom, and saves no position", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await reader.waitPositionQuiet(page, 1000);
		const before = await positionMark(page);

		const middle = await selectWordAt(page, "middle");
		expect(middle.bar.top).toBeGreaterThanOrEqual(middle.sel.bottom + 30);

		await clearSelection(page);
		const bottom = await selectWordAt(page, "last");
		const barHeight = bottom.bar.bottom - bottom.bar.top;
		expect(
			bottom.sel.bottom + 34 + barHeight,
			"the last line leaves no room for the toolbar below it",
		).toBeGreaterThan(bottom.viewportHeight - 12);
		expect(bottom.bar.bottom).toBeLessThanOrEqual(bottom.sel.top - 64);

		await clearSelection(page);
		await expect(page.getByRole("toolbar")).toHaveCount(0);
		await reader.waitPositionQuiet(page, 1000);
		expect(await positionMark(page), "selecting saved nothing").toEqual(before);
	});
});
