import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import type { HarnessWindow } from "../helpers/layout-harness";
import {
	controllerWord,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	scrollTop,
	sectionStart,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * Scrolls nobody on the reader's side made (part 2 §7.3): the browser's find,
 * a focus, assistive technology. Each one here is the browser's own scroll,
 * never a call into the controller.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;
const BOOK_WORDS = 60 * (WORDS + 2);

type ForeignWindow = HarnessWindow & {
	harness: {
		typography(change: Record<string, unknown>): void;
		controller: { navigate(word: number, source: "jump"): void };
	};
};

async function open(page: Page, start = START) {
	await openPositionHarness(page, { sections: 60, words: WORDS, start });
	await rest(page);
}

/** Focuses the paragraph holding `word`, which the browser scrolls into view when it is not. */
const focusParagraphOf = (page: Page, word: number) =>
	page.evaluate((w) => {
		const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
		const p = [...document.querySelectorAll<HTMLElement>(".lf-section p")].find((el) =>
			token.test(el.textContent ?? ""),
		);
		if (!p) throw new Error(`w${w} is not mounted`);
		p.tabIndex = -1;
		p.focus();
	}, word);

/**
 * Puts a focusable block one line high into the line `px` below the viewport
 * top and focuses it once the layout has settled. Cut by the viewport edge, the
 * browser scrolls it only as far as that edge.
 */
async function focusBlockAt(page: Page, px: number) {
	await page.evaluate((by) => {
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		const y = viewport.getBoundingClientRect().top + by;
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const match of (node.textContent ?? "").matchAll(/w\d+/g)) {
				const range = document.createRange();
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const box = range.getClientRects()[0];
				if (!box || box.top < y) continue;
				const block = document.createElement("span");
				block.id = "foreign-target";
				block.tabIndex = -1;
				block.style.cssText = "display:inline-block;width:1px;height:120px;vertical-align:top";
				range.insertNode(block);
				return;
			}
		}
		throw new Error(`no line ${by} px below the top`);
	}, px);
	await rest(page);
	// Past AIM_SETTLE_MS of the relayout the insert causes: a scroll end that close to one is never foreign.
	await page.waitForTimeout(400);
	const before = { top: await scrollTop(page), word: await oracleTopWord(page) };
	await page.evaluate(() => (document.getElementById("foreign-target") as HTMLElement).focus());
	return before;
}

test.describe("foreign scrolls", () => {
	test.use({ viewport: PHONE });

	test("I18: a focus that scrolls more than half a screen saves the word it rests on as a foreign scroll", async ({
		page,
	}) => {
		await open(page);
		await readingPace(page);
		await focusParagraphOf(page, START + 900);
		await rest(page);
		const word = await oracleTopWord(page);
		expect(word, "the focus scrolled the view").toBeGreaterThan(START + 200);
		expect(await saves(page)).toEqual([{ word, source: "foreign-scroll" }]);
	});

	test("I18: a focus after the reader's own jump has come to rest is still saved as a foreign scroll", async ({
		page,
	}) => {
		await open(page);
		const target = START + 3000;
		await page.evaluate(
			(w) => (window as unknown as ForeignWindow).harness.controller.navigate(w, "jump"),
			target,
		);
		await rest(page);
		expect(await saves(page)).toEqual([{ word: target, source: "jump" }]);
		await readingPace(page);
		await focusParagraphOf(page, target + 900);
		await rest(page);
		const word = await oracleTopWord(page);
		expect(word, "the focus scrolled the view").toBeGreaterThan(target + 200);
		expect((await saves(page)).at(-1)).toEqual({ word, source: "foreign-scroll" });
	});

	test("N20: a focus scroll more than half a screen long right after a relayout signal that moved nothing is no foreign scroll: nothing is saved", async ({
		page,
	}) => {
		await open(page);
		await readingPace(page);
		await page.evaluate((w) => {
			// As a ResizeObserver's first observation reports: nothing moved, so no re-aim claims the scroll.
			(window as unknown as ForeignWindow).harness.layout.relayout();
			const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
			const p = [...document.querySelectorAll<HTMLElement>(".lf-section p")].find((el) =>
				token.test(el.textContent ?? ""),
			) as HTMLElement;
			p.tabIndex = -1;
			p.focus();
		}, START + 900);
		const moved = await oracleTopWord(page);
		await rest(page);
		await page.waitForTimeout(1000);
		await rest(page);
		expect(moved, "the focus scrolled the view").toBeGreaterThan(START + 200);
		expect(await saves(page)).toEqual([]);
		expect(await controllerWord(page)).toBe(START);
	});

	test("I18b: a focus that scrolls under half a screen saves nothing, and a relayout then keeps the spot it moved to", async ({
		page,
	}) => {
		await open(page);
		await readingPace(page);
		const before = await focusBlockAt(page, PHONE.height - 60);
		await rest(page);
		const by = (await scrollTop(page)) - before.top;
		expect(by, "the focus scrolled the view").toBeGreaterThan(20);
		expect(by, "by less than half a screen").toBeLessThan(PHONE.height / 2);
		const word = await oracleTopWord(page);
		expect(word, "onto another top word").toBeGreaterThan(before.word);
		expect(await saves(page), "nothing is saved").toEqual([]);
		expect(await controllerWord(page), "the position stays").toBe(START);

		await page.evaluate(() =>
			(window as unknown as ForeignWindow).harness.typography({ fontSizePx: 19 }),
		);
		await rest(page);
		expect(await oracleTopWord(page), "the relayout keeps the spot the focus moved to").toBe(word);
		expect(await saves(page), "and saves nothing").toEqual([]);
	});

	test("I18: a late figure above, a face swap and content shrinking under the end are no foreign scrolls: nothing is saved", async ({
		page,
	}) => {
		await open(page);
		await page.evaluate(() => {
			const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect().top;
			const above = [...document.querySelectorAll<HTMLElement>(".lf-section p")].filter(
				(p) => p.getBoundingClientRect().bottom < top - 40,
			);
			const figure = above.at(-1);
			if (!figure) throw new Error("no paragraph above the viewport");
			figure.style.paddingTop = "900px";
		});
		await rest(page);
		await page.evaluate(() => {
			(document.getElementById("host") as HTMLElement).style.fontSize = "21px";
			document.fonts.dispatchEvent(new Event("loadingdone"));
		});
		await rest(page);
		expect(await oracleTopWord(page)).toBe(START);
		expect(await saves(page), "nothing is saved").toEqual([]);

		await open(page, BOOK_WORDS - 400);
		await page.evaluate(() => {
			const v = document.querySelector(".lf-scroll") as HTMLElement;
			v.scrollTop = v.scrollHeight;
		});
		await rest(page);
		const atEnd = (await saves(page)).length;
		await page.evaluate(() => {
			const paragraphs = [...document.querySelectorAll<HTMLElement>(".lf-section p")];
			for (const p of paragraphs.slice(-3)) p.style.display = "none";
		});
		await rest(page);
		expect(await saves(page), "a shrink that pulls the view up saves nothing").toHaveLength(atEnd);
	});

	test("I18: at 1 fps a shrink that clamps the view up is no foreign scroll: nothing is saved @lowfps", async ({
		framedPage,
	}) => {
		test.setTimeout(120_000);
		const { page, setFrameMs } = await framedPage({ viewport: PHONE });
		await open(page, BOOK_WORDS - 400);
		await page.evaluate(() => {
			const v = document.querySelector(".lf-scroll") as HTMLElement;
			v.scrollTop = v.scrollHeight;
		});
		await rest(page);
		const atEnd = (await saves(page)).length;
		const top = await scrollTop(page);
		setFrameMs(1000);
		await page.evaluate(() => {
			const paragraphs = [...document.querySelectorAll<HTMLElement>(".lf-section p")];
			for (const p of paragraphs.slice(-3)) p.style.display = "none";
		});
		await rest(page, 3000);
		expect(await scrollTop(page), "the shrink pulled the view up").toBeLessThan(
			top - PHONE.height / 2,
		);
		expect(await saves(page), "and saved nothing").toHaveLength(atEnd);
	});
});
