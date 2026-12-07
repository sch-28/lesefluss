import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import type { HarnessWindow } from "../helpers/layout-harness";
import {
	controllerWord,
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
 * Desktop mouse input in scroll mode (LESE-240), titled by §17 row id: the
 * missing scrollbar, a selection drag held at the edge and a middle-click
 * autoscroll. Its own file because classic scrollbars and middle-click
 * autoscroll (off in Chromium on Linux) need launch options, which a describe
 * cannot set.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;

async function open(page: Page, params: Record<string, string | number> = {}) {
	await openPositionHarness(page, { sections: 60, words: WORDS, start: START, ...params });
}

const lastSelection = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.selections.at(-1) ?? null);

// Headless Chromium hides scrollbars unless told not to: without the flag, I4 would pass on any CSS.
test.use({
	viewport: { width: 1280, height: 800 },
	hasTouch: false,
	launchOptions: {
		ignoreDefaultArgs: ["--hide-scrollbars"],
		args: ["--enable-blink-features=MiddleClickAutoscroll"],
	},
});

test.describe("mouse lane", () => {
	test("I4: the scroll view draws no scrollbar, so there is none to drag", async ({ page }) => {
		await open(page);
		const { control, gutter, overflows } = await page.evaluate(() => {
			const probe = document.createElement("div");
			probe.style.cssText = "overflow:scroll;width:100px;height:100px";
			document.body.append(probe);
			const control = probe.offsetWidth - probe.clientWidth;
			probe.remove();
			const v = document.querySelector(".lf-scroll") as HTMLElement;
			return {
				control,
				gutter: v.offsetWidth - v.clientWidth,
				overflows: v.scrollHeight > v.clientHeight,
			};
		});
		expect(control, "classic scrollbars are on in this launch").toBeGreaterThan(0);
		expect(overflows, "the view has something to scroll").toBe(true);
		expect(gutter, "no scrollbar gutter on the scroll view").toBe(0);
	});

	test("I4b: a text press whose pointerup never comes still saves the wheel scroll's word at rest", async ({
		page,
	}) => {
		await open(page);
		await readingPace(page);
		const from = await scrollTop(page);
		await page.mouse.move(400, 300);
		await page.mouse.down();
		await page.mouse.wheel(0, 1200);
		await sleep(300);
		const cdp = await page.context().newCDPSession(page);
		// The button is up again with no mouseup: the next move reports `buttons: 0`.
		await cdp.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: 500,
			y: 400,
			button: "none",
			buttons: 0,
		});
		await rest(page);
		await sleep(2500);
		await rest(page);
		expect((await scrollTop(page)) - from, "the wheel scrolled the view").toBeGreaterThan(100);
		await expectSavedAtRest(page, "dropped pointerup");
		await expectStill(page);
	});

	test("I4d: a selection drag held past the bottom edge scrolls the view and extends the selection; the word at rest is saved with no pull back", async ({
		page,
	}) => {
		await open(page, { input: 1 });
		await readingPace(page);
		const from = await scrollTop(page);
		await page.mouse.move(400, 300);
		await page.mouse.down();
		await page.mouse.move(400, 600, { steps: 5 });
		const mid = await lastSelection(page);
		expect(mid, "the drag made the reader's own selection").not.toBeNull();
		for (let i = 0; i < 20; i++) {
			await page.mouse.move(400, 798 + (i % 2));
			await sleep(60);
		}
		const held = await lastSelection(page);
		expect(held && mid && held.end > mid.end, "the selection extends past the edge").toBe(true);
		await page.mouse.up();
		await rest(page);
		expect((await scrollTop(page)) - from, "the selection drag scrolled the view").toBeGreaterThan(
			50,
		);
		await expectSavedAtRest(page, "selection edge scroll");
		await expectStill(page);
	});
	/** A middle click on the text, then the mouse `by` px below it for `ms`, then a left click stops it. */
	async function middleClickAutoscroll(page: Page, by: number, ms: number) {
		await page.mouse.move(400, 300);
		await page.mouse.down({ button: "middle" });
		await page.mouse.up({ button: "middle" });
		await page.mouse.move(400, 300 + by, { steps: 4 });
		await sleep(ms);
		await page.mouse.down();
		await page.mouse.up();
	}

	for (const [length, by, ms] of [
		["under half a screen", 30, 300],
		["over a screen", 120, 900],
	] as const) {
		test(`I4c: a middle-click autoscroll ${length} saves the word where the stopping click leaves it, once`, async ({
			page,
		}) => {
			await open(page);
			await readingPace(page);
			const from = await scrollTop(page);
			await middleClickAutoscroll(page, by, ms);
			await rest(page);
			const moved = (await scrollTop(page)) - from;
			expect(moved, "the autoscroll scrolled the view").toBeGreaterThan(20);
			if (length === "over a screen") expect(moved).toBeGreaterThan(800);
			else expect(moved).toBeLessThan(400);
			await expectSavedAtRest(page, "middle-click autoscroll");
			expect(await saves(page), "one save, at rest").toHaveLength(1);
			await expectStill(page);
		});
	}

	test("I4c: a jump after a middle click the mouse never moved from is no user scroll: nothing is saved", async ({
		page,
	}) => {
		await open(page);
		await readingPace(page);
		await page.mouse.move(400, 300);
		await page.mouse.down({ button: "middle" });
		await page.mouse.up({ button: "middle" });
		await page.evaluate(
			(word) =>
				(
					window as unknown as { harness: { controller: { jump(word: number): void } } }
				).harness.controller.jump(word),
			sectionStart(40, WORDS) + 2,
		);
		await rest(page);
		await page.mouse.down();
		await page.mouse.up();
		await rest(page);
		expect(await saves(page), "a jump browses and saves nothing").toEqual([]);
		expect(await controllerWord(page)).toBe(START);
	});
});
