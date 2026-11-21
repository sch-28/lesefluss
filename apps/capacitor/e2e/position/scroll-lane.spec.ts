import { type CDPSession, expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type HarnessWindow, type TopShifts, topShiftTracker } from "../helpers/layout-harness";
import {
	browseAnchor,
	controllerWord,
	dragAndHold,
	fling,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	scrollTop,
	sectionStart,
	tap,
	touch,
	touchCancels,
	touchDown,
	touchMove,
	touchUp,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * The scroll lane of the position harness (LESE-103.3), titled by §17 row id.
 * Every expected word comes from the oracle, never from the layout's own
 * sampling; the save log is the controller's writer, so its last entry is what
 * the DB would hold.
 */
const WORDS = 3000;
/** The first word of chapter 21 after its heading: it starts its line, so the oracle reads it at the top. */
const START = sectionStart(20, WORDS) + 2;

async function open(page: Page, params: Record<string, string | number> = {}) {
	const start = Number(params.start ?? START);
	await openPositionHarness(page, { sections: 60, words: WORDS, start, ...params });
	expect(await oracleTopWord(page), "the harness opens at its start word").toBe(start);
}

/**
 * The saved word is the word at rest, and the controller holds it. `moved`
 * bounds the scroll by the gesture alone, so a view the app pulled somewhere
 * else cannot pass by holding the same wrong word everywhere.
 */
async function expectSavedAtRest(
	page: Page,
	label: string,
	moved?: { from: number; min: number; max?: number },
) {
	if (moved) {
		const by = (await scrollTop(page)) - moved.from;
		expect(by, `${label}: the view moved as far as the gesture took it`).toBeGreaterThanOrEqual(
			moved.min,
		);
		if (moved.max !== undefined)
			expect(by, `${label}: and no farther`).toBeLessThanOrEqual(moved.max);
	}
	const expected = await oracleTopWord(page);
	const log = await saves(page);
	expect(log.at(-1)?.word, `${label}: the last save is the word at rest`).toBe(expected);
	expect(await controllerWord(page), `${label}: the controller holds the word at rest`).toBe(
		expected,
	);
	return expected;
}

/** After the rest, nothing more is saved and the word on screen stays the saved one. */
async function expectStill(page: Page, word: number, ms = 1500) {
	const count = (await saves(page)).length;
	await page.waitForTimeout(ms);
	await rest(page);
	expect(await oracleTopWord(page), "the word on screen stays").toBe(word);
	expect((await saves(page)).length, "nothing more is saved").toBe(count);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Grows the page above the viewport top: a late figure, and a non-canonical block (a goal divider, a discussion marker). */
const growAbove = (page: Page) =>
	page.evaluate(() => {
		const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect().top;
		const above = [...document.querySelectorAll<HTMLElement>(".lf-section p")].filter(
			(p) => p.getBoundingClientRect().bottom < top - 40,
		);
		const figure = above.at(-1);
		const marker = above.at(-3);
		if (!figure || !marker) throw new Error("no paragraph above the viewport");
		figure.style.paddingTop = `${Number.parseFloat(figure.style.paddingTop || "0") + 320}px`;
		const block = document.createElement("div");
		block.dataset.nc = "";
		block.style.height = "90px";
		block.textContent = "Goal reached";
		marker.before(block);
	});

test.describe("scroll lane", () => {
	// Touch input on a BeginFrameControl page sometimes never gets its ack, so only the 1 fps run is framed.
	test.use({ viewport: PHONE, hasTouch: true });

	test("I1: a wheel burst saves the word at rest", async ({ page }) => {
		await open(page);
		await page.mouse.move(195, 400);
		await readingPace(page);
		const from = await scrollTop(page);
		for (let i = 0; i < 4; i++) {
			await page.mouse.wheel(0, 300);
			await sleep(30);
		}
		await rest(page);
		const word = await expectSavedAtRest(page, "wheel burst", { from, min: 1100 });
		expect(word).toBeGreaterThan(START);
		await expectStill(page, word);
	});

	test("I2: a touch fling saves the word where the momentum rests", async ({ page }) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		const before = await scrollTop(page);
		await fling(cdp, 500, { steps: 12 });
		await rest(page);
		expect(await scrollTop(page), "the momentum went on past the drag").toBeGreaterThan(
			before + 520,
		);
		const word = await expectSavedAtRest(page, "fling");
		expect((await saves(page)).length, "one save, at rest").toBe(1);
		await expectStill(page, word);
	});

	test("I2b: a drag held still and then lifted saves the word under the finger", async ({
		page,
	}) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		const from = await scrollTop(page);
		await dragAndHold(cdp, 400, 600);
		await rest(page);
		// Held still before the lift: no momentum, the content moved with the finger.
		const word = await expectSavedAtRest(page, "drag held", { from, min: 370, max: 430 });
		expect(word).toBeGreaterThan(START);
		await expectStill(page, word);
	});

	test("I2d: a touchcancel mid-fling saves the word at rest", async ({ page }) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		await dragAndHold(cdp, 400, 0, "touchCancel");
		expect(await touchCancels(page), "the page saw the touchcancel").toBe(1);
		await rest(page);
		const word = await expectSavedAtRest(page, "touchcancel");
		expect(word).toBeGreaterThan(START);
		await expectStill(page, word);
	});

	test("I2e: a tap that stops a fling saves where the scroll stopped", async ({ page }) => {
		const glideAfter = async (stop: (cdp: CDPSession) => Promise<void>) => {
			await open(page);
			const cdp = await touch(page);
			await readingPace(page);
			await fling(cdp, 900, { steps: 10 });
			await sleep(60);
			const from = await scrollTop(page);
			await stop(cdp);
			await rest(page);
			return (await scrollTop(page)) - from;
		};
		const free = await glideAfter(async () => {});
		const tapped = await glideAfter((cdp) => tap(cdp));
		expect(tapped, "the tap stopped the momentum").toBeLessThan(free / 2);
		const word = await expectSavedAtRest(page, "tap stops fling");
		expect(word).toBeGreaterThan(START);
		await expectStill(page, word);
	});

	test("I2f: catch-and-flick saves the word where the second momentum rests", async ({ page }) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		await fling(cdp, 500, { steps: 10 });
		await sleep(80);
		const caught = await scrollTop(page);
		await fling(cdp, 500, { steps: 10 });
		await rest(page);
		expect(await scrollTop(page), "the second flick went on from the catch").toBeGreaterThan(
			caught + 500,
		);
		const word = await expectSavedAtRest(page, "catch-and-flick");
		await expectStill(page, word);
	});

	test("I2i: a finger that rests over 3 s mid-drag and then drags on saves the word where it lifts", async ({
		page,
	}) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		const from = await scrollTop(page);
		await touchDown(cdp, 650);
		await touchMove(cdp, 650, 450);
		await sleep(3500);
		await touchMove(cdp, 450, 250);
		await sleep(400);
		await touchUp(cdp);
		await rest(page);
		const word = await expectSavedAtRest(page, "rest mid-drag", { from, min: 380 });
		expect(word).toBeGreaterThan(START);
		await expectStill(page, word);
	});

	test("I12b: a move too fast to be reading saves the word from before it and browses", async ({
		page,
	}) => {
		await open(page);
		await page.mouse.move(195, 400);
		for (let i = 0; i < 12; i++) {
			await page.mouse.wheel(0, 2400);
			await sleep(40);
		}
		await rest(page);
		expect(await oracleTopWord(page)).toBeGreaterThan(START + 2000);
		// Settles before the run passes the long-move distance save as usual; the run then saves its start.
		expect((await saves(page)).at(-1), "the word from before the move is saved").toEqual({
			word: START,
			source: "browse",
		});
		expect(await controllerWord(page)).toBe(START);
		expect(await browseAnchor(page)).toBe(START);
		await expectStill(page, await oracleTopWord(page));
	});

	test("I13: rapid input, ten wheel bursts and taps in 2 s, saves the word at rest", async ({
		page,
	}) => {
		await open(page);
		const cdp = await touch(page);
		await page.mouse.move(195, 400);
		await readingPace(page);
		for (let i = 0; i < 10; i++) {
			await page.mouse.wheel(0, i % 3 === 2 ? -120 : 160);
			if (i % 2 === 1) await tap(cdp, 40);
			else await sleep(150);
		}
		await rest(page);
		const word = await expectSavedAtRest(page, "rapid input");
		await expectStill(page, word);
	});

	test("N5: a font reflow during a fling never changes the saved word", async ({ page }) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		await fling(cdp, 600, { steps: 10 });
		await page.evaluate(() => {
			(document.getElementById("host") as HTMLElement).style.fontSize = "21px";
			(window as unknown as HarnessWindow).harness.layout.relayout();
		});
		await rest(page);
		const word = await expectSavedAtRest(page, "font reflow mid-fling");
		await expectStill(page, word);
	});

	test("N6, N11, N12: growth above the top line during a fling, or after its save, never changes the saved word", async ({
		page,
	}) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		await fling(cdp, 600, { steps: 10 });
		await growAbove(page);
		await rest(page);
		const word = await expectSavedAtRest(page, "growth mid-fling");
		await expectStill(page, word);

		await growAbove(page);
		await rest(page);
		await expectStill(page, word);
		expect((await saves(page)).at(-1)?.word).toBe(word);
	});

	test("N15: an idle prepend while browsing keeps the top line and saves nothing", async ({
		page,
	}) => {
		await open(page);
		const target = sectionStart(40, WORDS) + 2;
		await page.evaluate(
			(word) =>
				(
					window as unknown as { harness: { controller: { jump(word: number): void } } }
				).harness.controller.jump(word),
			target,
		);
		await rest(page);
		expect(await oracleTopWord(page)).toBe(target);
		await page.evaluate(topShiftTracker);
		await page.mouse.move(195, 400);
		const tracked = () => page.evaluate(() => (window as unknown as { track: TopShifts }).track);
		for (let i = 0; i < 16 && (await tracked()).prepends === 0; i++) {
			await page.mouse.wheel(0, -2400);
			await rest(page);
		}
		const track = await tracked();
		expect(track.prepends, "a section was prepended at idle").toBeGreaterThan(0);
		expect(track.maxShift).toBeLessThanOrEqual(1);
		expect(await saves(page), "browsing saves nothing").toEqual([]);
		expect(await controllerWord(page), "the position stays the anchor").toBe(START);
	});

	test("N7, C7: 1 fps from mid-book, up past the previous chapter and down past the cap, saves every rest and keeps the top line @lowfps", async ({
		framedPage,
	}) => {
		test.setTimeout(600_000);
		const words = 600;
		const cap = 4;
		const chapter = 20;
		const start = sectionStart(chapter, words) + 2;
		const { page, setFrameMs } = await framedPage({ viewport: PHONE });
		await openPositionHarness(page, { sections: 40, words, cap, start });
		expect(await oracleTopWord(page)).toBe(start);
		await page.evaluate(topShiftTracker);
		setFrameMs(1000);
		await page.mouse.move(195, 400);

		const step = async (dy: number) => {
			await readingPace(page);
			await page.mouse.wheel(0, dy);
			await rest(page, 2500);
			return expectSavedAtRest(page, `1 fps step ${dy}`);
		};
		let word = start;
		for (let i = 0; i < 20 && word >= sectionStart(chapter - 1, words); i++)
			word = await step(-2400);
		expect(word, "up past the previous chapter's start").toBeLessThan(
			sectionStart(chapter - 1, words),
		);
		const past = sectionStart(chapter + cap + 1, words);
		for (let i = 0; i < 60 && word < past; i++) word = await step(2400);
		expect(word, "down past the mounted-section cap").toBeGreaterThanOrEqual(past);

		const track = await page.evaluate(() => (window as unknown as { track: TopShifts }).track);
		test.info().annotations.push({ type: "measured", description: JSON.stringify(track) });
		expect(track.prepends, "sections were prepended").toBeGreaterThan(0);
		expect(track.trims, "sections were trimmed").toBeGreaterThan(0);
		expect(track.maxMounted).toBeLessThanOrEqual(cap);
		expect(track.maxShift, "the top line moved at most 1 px").toBeLessThanOrEqual(1);
	});
});
