import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type HarnessWindow, wordAt } from "../helpers/layout-harness";
import {
	controllerWord,
	expectSavedAtRest,
	expectStill,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	scrollTop,
	sectionStart,
	sleep,
	tap,
	touch,
	touchDown,
	touchMove,
	touchUp,
} from "./fixtures";
import { installOracle, oracleTopWord } from "./oracle";

/**
 * Scroll-mode touch input the scroll lane does not drive (LESE-240), titled by
 * §17 row id: the browser's pan cancel, a drag through a jump, word taps and
 * selections, and books whose top line holds a heading, a figure or
 * a split word. Expected words come from the oracle, as in the scroll lane.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;
const HEADING = sectionStart(40, WORDS);

type InputWindow = HarnessWindow & {
	harness: {
		controller: { navigate(word: number, source: string): void };
		model: { text: string };
	};
};

async function open(page: Page, params: Record<string, string | number> = {}) {
	await openPositionHarness(page, { sections: 60, words: WORDS, start: START, ...params });
}

test.describe("input lane, touch", () => {
	test.use({ viewport: PHONE, hasTouch: true });

	test("I2j: the browser's pointercancel at a pan's start ends no press; the drag saves where it rests", async ({
		page,
	}) => {
		await open(page);
		await page.evaluate(() => {
			const w = window as unknown as { __panCancels: number };
			w.__panCancels = 0;
			window.addEventListener(
				"pointercancel",
				(e) => {
					if (e.pointerType === "touch") w.__panCancels++;
				},
				{ capture: true },
			);
		});
		const cdp = await touch(page);
		await readingPace(page);
		const from = await scrollTop(page);
		await touchDown(cdp, 650);
		await touchMove(cdp, 650, 350);
		await sleep(1500);
		expect(
			await page.evaluate(() => (window as unknown as { __panCancels: number }).__panCancels),
			"the pan fired a touch pointercancel",
		).toBeGreaterThan(0);
		expect(await saves(page), "the finger is still down: nothing is saved").toEqual([]);
		await touchUp(cdp);
		await rest(page);
		expect((await scrollTop(page)) - from, "the drag moved the view").toBeGreaterThan(250);
		await expectSavedAtRest(page, "pan");
		expect(await saves(page), "one save, at rest").toHaveLength(1);
	});

	test("I6c: a jump while the finger is down cancels the press's window; the drag that goes on saves where it rests", async ({
		page,
	}) => {
		const target = HEADING + 2;
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		await touchDown(cdp, 650);
		await touchMove(cdp, 650, 550);
		await page.evaluate(
			(w) => (window as unknown as InputWindow).harness.controller.navigate(w, "jump"),
			target,
		);
		await sleep(400);
		await readingPace(page);
		await touchMove(cdp, 550, 250);
		await sleep(200);
		await touchUp(cdp);
		await rest(page);
		const word = await expectSavedAtRest(page, "drag after the jump");
		expect(word, "the drag went on from the jump target").toBeGreaterThan(target);
		expect(word, "and not from where the press began").toBeLessThan(target + 600);
		expect(await saves(page), "the jump's save, then the drag's").toEqual([
			{ word: target, source: "jump" },
			{ word, source: "settle" },
		]);
	});

	test("I5: a word tap saves the tapped word and does not scroll", async ({ page }) => {
		await open(page, { input: 1 });
		const tapped = await wordAt(page, 195, 400);
		expect(tapped, "a word is drawn under the finger").not.toBeNull();
		const from = await scrollTop(page);
		const cdp = await touch(page);
		await tap(cdp, 80);
		await sleep(400);
		await rest(page);
		expect(await saves(page)).toEqual([{ word: tapped, source: "word-tap" }]);
		expect(await controllerWord(page)).toBe(tapped);
		expect(await scrollTop(page), "the tapped line stays where it was").toBe(from);
		await expectStill(page);
	});

	test("N9: a long press that selects words saves nothing", async ({ page }) => {
		await open(page, { input: 1 });
		// A foreign scroll under half a screen moves the top word without a save, so a
		// press taken as the user's would have a new word to save.
		await page.evaluate(() => {
			(document.querySelector(".lf-scroll") as HTMLElement).scrollTop += 120;
		});
		await rest(page);
		expect(await oracleTopWord(page), "the top word moved").not.toBe(START);
		expect(await saves(page)).toEqual([]);
		const cdp = await touch(page);
		await readingPace(page);
		await tap(cdp, 900);
		await sleep(600);
		await rest(page);
		const selected = await page.evaluate(
			() => (window as unknown as InputWindow).harness.selections.at(-1) ?? null,
		);
		expect(selected, "the long press selected a word").not.toBeNull();
		expect(await saves(page)).toEqual([]);
		expect(await controllerWord(page)).toBe(START);
	});

	test("C2: a view top in the gap above a chapter heading saves the heading's first word, not the last word before it", async ({
		page,
	}) => {
		await open(page, { start: HEADING });
		await page.mouse.move(195, 400);
		const headingTop = await page.evaluate(() => {
			const v = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect();
			const heading = [...document.querySelectorAll(".lf-section h2")].find(
				(h) => h.getBoundingClientRect().bottom > v.top,
			) as HTMLElement;
			return heading.getBoundingClientRect().top - v.top;
		});
		expect(Math.abs(headingTop), "the open put the heading item at the top").toBeLessThanOrEqual(2);
		await readingPace(page);
		await page.mouse.wheel(0, -400);
		await rest(page);
		await readingPace(page);
		// Back down to just above the heading: the top line is the previous chapter's gap.
		await page.mouse.wheel(0, 390);
		await rest(page);
		const gap = await page.evaluate(() => {
			const v = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect();
			const heading = [...document.querySelectorAll(".lf-section h2")].find(
				(h) => h.getBoundingClientRect().bottom > v.top,
			) as HTMLElement;
			return heading.getBoundingClientRect().top - v.top;
		});
		expect(gap, "the heading sits a little below the view top").toBeGreaterThan(0);
		expect(gap).toBeLessThan(40);
		const word = await expectSavedAtRest(page, "gap above the heading");
		expect(word, "the ceiling: the heading's first word").toBe(HEADING);
	});

	test("C3: a figure at the view top saves the first word after it, and the view stays", async ({
		page,
	}) => {
		const FIGURE = 500;
		await open(page, { start: HEADING, figure: FIGURE });
		await page.mouse.move(195, 400);
		await readingPace(page);
		await page.mouse.wheel(0, -1200);
		await rest(page);
		expect(await saves(page), "the read back saved a word before the figure").toHaveLength(1);
		await readingPace(page);
		await page.mouse.wheel(0, 1200 - FIGURE / 2);
		await rest(page);
		const inFigure = await page.evaluate(() => {
			const v = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect();
			return [...document.querySelectorAll("img")].some((img) => {
				const box = img.getBoundingClientRect();
				return box.top < v.top && box.bottom > v.top + 100;
			});
		});
		expect(inFigure, "the view top cuts through the figure").toBe(true);
		const word = await expectSavedAtRest(page, "figure at the top");
		expect(word, "the first word after the figure").toBe(HEADING);
		await expectStill(page, 3000);
	});

	test("C4: hyphenated words and dashes keep their own spans; the word at rest is saved", async ({
		page,
	}) => {
		await open(page, { splits: 1 });
		const text = await page.evaluate(() => (window as unknown as InputWindow).harness.model.text);
		await installOracle(page, text);
		const spans = await page.evaluate(() => {
			const { layout } = (window as unknown as InputWindow).harness as unknown as {
				layout: { rectsFor(span: { start: number; end: number }): DOMRect[] };
			};
			const v = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect();
			const range = document.createRange();
			const out: { token: string; drawn: number[]; span: number[] }[] = [];
			const walker = document.createTreeWalker(
				document.querySelector(".lf-reader") as Node,
				NodeFilter.SHOW_TEXT,
			);
			for (let node = walker.nextNode(); node && out.length < 8; node = walker.nextNode()) {
				for (const m of (node.textContent ?? "").matchAll(/w(\d+)(-x|—)/g)) {
					const isDash = m[2] === "—";
					const from = isDash ? m.index + m[1].length + 1 : m.index;
					const to = isDash ? from + 1 : m.index + m[0].length;
					range.setStart(node, from);
					range.setEnd(node, to);
					const drawn = range.getBoundingClientRect();
					if (drawn.height === 0 || drawn.top < v.top || drawn.bottom > v.bottom) continue;
					const word = Number(m[1]) + (isDash ? 1 : 0);
					const rects = layout.rectsFor({ start: word, end: word + 1 });
					const left = Math.min(...rects.map((r) => r.left));
					const right = Math.max(...rects.map((r) => r.right));
					out.push({
						token: isDash ? "—" : m[0],
						drawn: [drawn.left, drawn.right],
						span: [left, right],
					});
				}
			}
			return out;
		});
		expect(
			spans.some((s) => s.token === "—"),
			"a dash is on screen",
		).toBe(true);
		expect(
			spans.some((s) => s.token.endsWith("-x")),
			"a hyphenated word is on screen",
		).toBe(true);
		for (const { token, drawn, span } of spans) {
			expect(
				Math.abs(span[0] - drawn[0]),
				`${token}: its span starts at its first glyph`,
			).toBeLessThan(1);
			expect(Math.abs(span[1] - drawn[1]), `${token}: and ends at its last`).toBeLessThan(1);
		}
		await page.mouse.move(195, 400);
		for (const delta of [700, 333, 1210]) {
			await readingPace(page);
			await page.mouse.wheel(0, delta);
			await rest(page);
			await expectSavedAtRest(page, `wheel ${delta}`);
		}
	});
});
