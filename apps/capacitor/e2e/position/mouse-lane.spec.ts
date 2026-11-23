import { type CDPSession, expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import {
	expectSavedAtRest,
	expectStill,
	openPositionHarness,
	readingPace,
	rest,
	saves,
	scrollTop,
	sectionStart,
	sleep,
} from "./fixtures";

/**
 * Desktop mouse input in scroll mode (LESE-240), titled by §17 row id: scrollbar
 * drags and a selection drag's autoscroll. Its own file because showing classic
 * scrollbars needs launch options, which a describe cannot set.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;

async function open(page: Page, params: Record<string, string | number> = {}) {
	await openPositionHarness(page, { sections: 60, words: WORDS, start: START, ...params });
}

/** The scroll viewport's top, its vertical scrollbar's x and its thumb's middle y. */
const scrollbar = (page: Page) =>
	page.evaluate(() => {
		const v = document.querySelector(".lf-scroll") as HTMLElement;
		const box = v.getBoundingClientRect();
		const gutter = v.offsetWidth - v.clientWidth;
		const thumb = Math.max(20, (v.clientHeight * v.clientHeight) / v.scrollHeight);
		const thumbTop = (v.scrollTop / (v.scrollHeight - v.clientHeight)) * (v.clientHeight - thumb);
		return {
			gutter,
			x: box.right - gutter / 2,
			y: box.top + thumbTop + thumb / 2,
			top: box.top,
		};
	});

// Headless Chromium hides scrollbars unless told not to.
test.use({
	viewport: { width: 1280, height: 800 },
	hasTouch: false,
	launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
});

test.describe("mouse lane", () => {
	async function dragScrollbar(
		page: Page,
		by: number,
		release: (cdp: CDPSession) => Promise<void>,
	) {
		const bar = await scrollbar(page);
		expect(bar.gutter, "the view draws a classic scrollbar").toBeGreaterThan(0);
		const cdp = await page.context().newCDPSession(page);
		await page.mouse.move(bar.x, bar.y);
		await page.mouse.down();
		for (let i = 1; i <= 10; i++) {
			await page.mouse.move(bar.x, bar.y + (by * i) / 10);
			await sleep(16);
		}
		await release(cdp);
	}

	test("I4: a scrollbar drag saves the word where it rests", async ({ page }) => {
		await open(page);
		await readingPace(page);
		const from = await scrollTop(page);
		await dragScrollbar(page, 40, () => page.mouse.up());
		await rest(page);
		expect((await scrollTop(page)) - from, "the drag scrolled the view").toBeGreaterThan(100);
		await expectSavedAtRest(page, "scrollbar drag");
		expect(await saves(page), "one save, at rest").toHaveLength(1);
		await expectStill(page);
	});

	test("I4b: a scrollbar drag whose pointerup never comes still saves the word at rest", async ({
		page,
	}) => {
		await open(page);
		await readingPace(page);
		const from = await scrollTop(page);
		await dragScrollbar(page, 40, async (cdp) => {
			const bar = await scrollbar(page);
			// The button is up again with no mouseup: the next move reports `buttons: 0`.
			await cdp.send("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				x: bar.x - 300,
				y: 400,
				button: "none",
				buttons: 0,
			});
		});
		await rest(page);
		await sleep(2500);
		await rest(page);
		expect((await scrollTop(page)) - from, "the drag scrolled the view").toBeGreaterThan(100);
		await expectSavedAtRest(page, "dropped pointerup");
	});

	test("I4d: a selection drag past the bottom edge autoscrolls, and the word at rest is saved with no pull back", async ({
		page,
	}) => {
		await open(page, { input: 1 });
		await readingPace(page);
		const from = await scrollTop(page);
		await page.mouse.move(400, 300);
		await page.mouse.down();
		await page.mouse.move(400, 600, { steps: 5 });
		for (let i = 0; i < 20; i++) {
			await page.mouse.move(400, 798 + (i % 2));
			await sleep(60);
		}
		await page.mouse.up();
		await rest(page);
		expect((await scrollTop(page)) - from, "the selection drag scrolled the view").toBeGreaterThan(
			50,
		);
		await expectSavedAtRest(page, "selection autoscroll");
		await expectStill(page);
	});
});
