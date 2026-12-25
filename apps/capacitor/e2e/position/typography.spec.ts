import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type HarnessWindow, openHarness, wordsOnPage } from "../helpers/layout-harness";
import {
	controllerWord,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	sectionStart,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * Every typography setting is a relayout that re-shows the kept word
 * (LESE-92.8): the word stays on screen, the controller keeps it and nothing
 * is saved. The word on screen is read off the DOM, not from the layout.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;

const CHANGES: [string, Record<string, unknown>][] = [
	["a larger font size", { fontSizePx: 26 }],
	["the largest font size", { fontSizePx: 40 }],
	["a smaller font size", { fontSizePx: 14 }],
	["line spacing", { lineHeight: 2.3 }],
	["letter and word spacing", { letterSpacing: 0.12, wordSpacing: 0.3 }],
	["paragraph spacing", { paragraphSpacing: 2.6 }],
	["another font", { fontFamily: "'Courier New', monospace" }],
	["justify with hyphenation", { isJustified: true, lang: "en" }],
	["justify without hyphenation", { isJustified: true, hyphenation: false, lang: "en" }],
	["a narrower column and wider margins", { columnPx: 420, marginPx: 40 }],
	["Book formatting off", { formatting: "off" }],
	["Book formatting reduced", { formatting: "reduced" }],
	["Book formatting full", { formatting: "full" }],
];

const setTypography = (page: Page, change: Record<string, unknown>) =>
	page.evaluate(
		(c) =>
			(
				window as unknown as HarnessWindow & {
					harness: { typography(change: Record<string, unknown>): void };
				}
			).harness.typography(c),
		change,
	);

/** Page layout places synchronously: two frames show the result. */
const framesDrawn = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** The top of the kept word's first box against the scroll viewport's top, by text search. */
const wordTopOffset = (page: Page, word: number) =>
	page.evaluate((w) => {
		const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect().top;
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const match = token.exec(node.textContent ?? "");
			if (!match) continue;
			const range = document.createRange();
			const at = match.index + match[1].length;
			range.setStart(node, at);
			range.setEnd(node, at + `w${w}`.length);
			return range.getClientRects()[0].top - top;
		}
		return null;
	}, word);

test.describe("typography relayout", () => {
	test.use({ viewport: PHONE });

	test("scroll: every text setting keeps the word at the top line and saves nothing", async ({
		page,
	}) => {
		await openPositionHarness(page, { sections: 60, words: WORDS, start: START, hints: 1 });
		expect(await oracleTopWord(page)).toBe(START);
		for (const [label, change] of CHANGES) {
			await setTypography(page, change);
			await rest(page);
			expect(await oracleTopWord(page), `${label}: the kept word stays at the top`).toBe(START);
			expect(await controllerWord(page), `${label}: the controller keeps it`).toBe(START);
		}
		expect(await saves(page), "a relayout saves nothing").toEqual([]);
	});

	test("scroll: a kept word mid-paragraph stays on the top line", async ({ page }) => {
		await openPositionHarness(page, { sections: 60, words: WORDS, start: START, hints: 1 });
		await page.mouse.move(195, 400);
		await readingPace(page);
		await page.mouse.wheel(0, 900);
		await rest(page);
		const kept = await controllerWord(page);
		const keptOffset = await page.evaluate(
			() => (window as unknown as HarnessWindow).harness.controller.kept().offsetPx,
		);
		const count = (await saves(page)).length;
		expect(kept).toBeGreaterThan(START);
		expect(await wordTopOffset(page, kept)).toBeCloseTo(keptOffset, 0);
		for (const [label, change] of CHANGES) {
			await setTypography(page, change);
			await rest(page);
			const offset = await wordTopOffset(page, kept);
			expect(
				Math.abs((offset ?? Number.NaN) - keptOffset),
				`${label}: the kept word stays where it was on the top line`,
			).toBeLessThanOrEqual(1);
			expect(await controllerWord(page), `${label}: the controller keeps it`).toBe(kept);
		}
		expect((await saves(page)).length, "a relayout saves nothing").toBe(count);
	});

	test("page: every text setting keeps the word on the page and saves nothing", async ({
		page,
	}) => {
		await openHarness(page, {
			mode: "page",
			sections: 60,
			words: WORDS,
			start: START,
			anim: 0,
			hints: 1,
		});
		await page.locator(".lf-pages").focus();
		await readingPace(page);
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
		await framesDrawn(page);
		const kept = await controllerWord(page);
		const count = (await saves(page)).length;
		expect(kept).toBeGreaterThan(START);
		for (const [label, change] of CHANGES) {
			await setTypography(page, change);
			await framesDrawn(page);
			expect(await wordsOnPage(page), `${label}: the kept word is on the page`).toContain(kept);
			expect(await controllerWord(page), `${label}: the controller keeps it`).toBe(kept);
		}
		expect((await saves(page)).length, "a relayout saves nothing").toBe(count);
	});

	test("Book formatting drops the book's alignment; justify hyphenates in the book's language", async ({
		page,
	}) => {
		await openPositionHarness(page, { sections: 4, words: WORDS, start: 0, hints: 1 });
		const aligned = () =>
			page.evaluate(() => {
				const p = document.querySelector<HTMLElement>('.lf-section p[style*="text-align"]');
				return p ? getComputedStyle(p).textAlign : null;
			});
		expect(await aligned()).toBe("right");
		await setTypography(page, { formatting: "reduced" });
		expect(await aligned()).toBe("start");
		await setTypography(page, { formatting: "full", isJustified: true, lang: "de" });
		const p = await page.evaluate(() => {
			const el = document.querySelector(".lf-section p:not([style])") as HTMLElement;
			const style = getComputedStyle(el);
			return {
				align: style.textAlign,
				hyphens: style.hyphens,
				lang: el.closest("[lang]")?.getAttribute("lang"),
			};
		});
		expect(p).toEqual({ align: "justify", hyphens: "auto", lang: "de" });
	});
});
