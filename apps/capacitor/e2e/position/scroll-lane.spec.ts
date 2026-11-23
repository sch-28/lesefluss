import { type CDPSession, expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import {
	type HarnessWindow,
	openHarness,
	type TopShifts,
	topShiftTracker,
} from "../helpers/layout-harness";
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

type LaneWindow = HarnessWindow & {
	__lastScrollAt: number;
	harness: {
		detach(): void;
		api: { goToWord(word: number): void };
		controller: { dispose(): Promise<void>; readFromHere(): void };
		typography(change: Record<string, unknown>): void;
	};
};

const BOOK_WORDS = 60 * (WORDS + 2);
const TARGET = sectionStart(40, WORDS) + 2;

const goTo = (page: Page, word: number) =>
	page.evaluate((w) => (window as unknown as LaneWindow).harness.api.goToWord(w), word);

const keptWord = (page: Page) =>
	page.evaluate(() => (window as unknown as LaneWindow).harness.controller.kept().word);

const readFromHere = (page: Page) =>
	page.evaluate(() => (window as unknown as LaneWindow).harness.controller.readFromHere());

const typography = (page: Page, change: Record<string, unknown>) =>
	page.evaluate((c) => (window as unknown as LaneWindow).harness.typography(c), change);

/** How far `word`'s drawn token sits below the scroll viewport's top, or null when it is not drawn. */
const lineOffset = (page: Page, word: number) =>
	page.evaluate((w) => {
		const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect().top;
		const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const match = token.exec(node.textContent ?? "");
			if (!match) continue;
			const range = document.createRange();
			const at = match.index + match[1].length;
			range.setStart(node, at);
			range.setEnd(node, at + `w${w}`.length);
			const box = range.getClientRects()[0];
			if (box) return box.top - top;
		}
		return null;
	}, word);

async function expectOnTopLine(page: Page, word: number, label: string) {
	const offset = await lineOffset(page, word);
	expect(offset, `${label}: the word is drawn`).not.toBeNull();
	expect(Math.abs(offset as number), `${label}: its line is at the top ±2 px`).toBeLessThanOrEqual(
		2,
	);
}

/** Opens at `start` without asking that it start its line: a word past the last top line cannot. */
const openAnywhere = (page: Page, params: Record<string, string | number>) =>
	openPositionHarness(page, { sections: 60, words: WORDS, start: START, ...params });

/** Wheels on to the book's end at a reading pace from a few screens before it; returns the word saved there. */
async function readToTheEnd(page: Page) {
	await openAnywhere(page, { start: BOOK_WORDS - 400 });
	await page.mouse.move(195, 400);
	await readingPace(page);
	await page.mouse.wheel(0, 6000);
	await rest(page);
	const atEnd = await page.evaluate(() => {
		const v = document.querySelector(".lf-scroll") as HTMLElement;
		return v.scrollHeight - v.clientHeight - v.scrollTop;
	});
	expect(atEnd, "the view is at the book's end").toBeLessThan(1);
	const word = await expectSavedAtRest(page, "read to the end");
	expect(await saves(page), "one save, at rest").toHaveLength(1);
	return word;
}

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

	test("L1: opening at word 0 on the chapter heading saves nothing", async ({ page }) => {
		await open(page, { start: 0 });
		await page.waitForTimeout(1000);
		await rest(page);
		expect(await oracleTopWord(page)).toBe(0);
		expect(await saves(page)).toEqual([]);
	});

	test("L1: opening at word 0 of a book with a cover above it shows the cover and saves nothing (LESE-238)", async ({
		page,
	}) => {
		await open(page, { start: 0, cover: 600 });
		await page.waitForTimeout(1000);
		await rest(page);
		const coverTop = await page.evaluate(
			() => (document.querySelector(".lf-image") as HTMLElement).getBoundingClientRect().top,
		);
		expect(await scrollTop(page), "the view is at the book's very top").toBe(0);
		expect(coverTop, "the cover is on screen").toBeLessThan(PHONE.height / 2);
		expect(await controllerWord(page)).toBe(0);
		expect(await saves(page)).toEqual([]);

		await typography(page, { fontSizePx: 22 });
		await rest(page);
		expect(await scrollTop(page), "a relayout keeps the cover in view").toBe(0);
		expect(await saves(page), "and saves nothing").toEqual([]);
	});

	test("L2, L2n: a saved word reopened ×5 at 1 fps, and ×2 in a book with subheads and alignment hints, comes back on the top line and saves nothing @lowfps", async ({
		page,
		framedPage,
	}) => {
		test.setTimeout(300_000);
		const framed = await framedPage({ viewport: PHONE });
		framed.setFrameMs(1000);
		const books: [Record<string, number>, number][] = [
			[{}, 5],
			[{ subheads: 150, hints: 1 }, 2],
		];
		for (const [book, reopens] of books) {
			const params = { sections: 60, words: WORDS, ...book };
			await openPositionHarness(page, { ...params, start: START });
			await page.mouse.move(195, 400);
			await readingPace(page);
			await page.mouse.wheel(0, 900);
			await rest(page);
			const saved = await expectSavedAtRest(page, "read on");
			for (let i = 0; i < reopens; i++) {
				const label = `${JSON.stringify(book)} reopen ${i + 1} at 1 fps`;
				await openPositionHarness(framed.page, { ...params, start: saved });
				await rest(framed.page, 1500);
				await expectOnTopLine(framed.page, saved, label);
				expect(await saves(framed.page), `${label} saves nothing`).toEqual([]);
				expect(await controllerWord(framed.page)).toBe(saved);
			}
		}
	});

	test("C1, L3: at the book's end a read saves once with no chase, and a reopen there or past the last top line saves nothing", async ({
		page,
	}) => {
		const end = await readToTheEnd(page);
		await expectStill(page, end);
		for (let i = 0; i < 3; i++) {
			await open(page, { start: end });
			await page.waitForTimeout(500);
			await rest(page);
			expect(await saves(page), `reopen ${i + 1} at the end saves nothing`).toEqual([]);
		}

		const past = BOOK_WORDS - 5;
		await openAnywhere(page, { start: past });
		await page.waitForTimeout(1000);
		await rest(page);
		expect(await oracleTopWord(page), "the last words cannot reach the top").toBeLessThan(past);
		expect(await saves(page), "the view's end is not chased into a save").toEqual([]);
		expect(await controllerWord(page)).toBe(past);
		await typography(page, { fontSizePx: 22 });
		await rest(page);
		expect(await saves(page), "nor after a relayout").toEqual([]);
		expect(await controllerWord(page)).toBe(past);
	});

	test("L6: an unmount mid-fling or right after a wheel burst saves the word on the top line at that moment, once", async ({
		page,
	}) => {
		const unmountMoving = async (input: () => Promise<void>) => {
			await open(page);
			await readingPace(page);
			await input();
			const at = await page.evaluate(() => {
				const w = window as unknown as LaneWindow & HarnessWindow;
				const moving = performance.now() - w.__lastScrollAt < 100;
				const before = w.harness.saves.length;
				w.harness.detach();
				// The leave freezes the view where it was, so the oracle reads the word of that moment.
				const viewport = document.querySelector(".lf-scroll") as HTMLElement;
				const top = viewport.scrollTop;
				viewport.style.overflow = "hidden";
				viewport.scrollTop = top;
				return { moving, top, before };
			});
			await sleep(300);
			await page.evaluate((top) => {
				(document.querySelector(".lf-scroll") as HTMLElement).scrollTop = top;
			}, at.top);
			await rest(page);
			expect(at.moving, "the view was still moving at the unmount").toBe(true);
			const word = await oracleTopWord(page);
			expect(word).toBeGreaterThan(START);
			const log = await saves(page);
			expect(log.at(-1), "the last save is the word at the unmount").toEqual({
				word,
				source: "settle",
			});
			expect(
				log.filter((s) => s.word === word),
				"saved once",
			).toHaveLength(1);
			expect(log.length - at.before, "the unmount adds at most that one save").toBeLessThanOrEqual(
				1,
			);
			return log.length - at.before;
		};
		const flingSaves = await unmountMoving(async () => {
			const cdp = await touch(page);
			await fling(cdp, 900, { steps: 10 });
			await sleep(60);
		});
		expect(flingSaves, "mid-fling, the unmount is what saves").toBe(1);
		await unmountMoving(async () => {
			await page.mouse.move(195, 400);
			for (let i = 0; i < 4; i++) {
				await page.mouse.wheel(0, 300);
				await sleep(30);
			}
		});
	});

	test("L8: leaving within 500 ms of the opening's or a jump's landing saves nothing", async ({
		page,
	}) => {
		const leave = () =>
			page.evaluate(async () => {
				const { harness } = window as unknown as LaneWindow;
				harness.detach();
				await harness.controller.dispose();
			});
		await openHarness(page, { sections: 60, words: WORDS, start: START });
		await leave();
		await page.waitForTimeout(1000);
		expect(await saves(page), "leaving the opening's landing").toEqual([]);

		await open(page);
		await readingPace(page);
		await goTo(page, TARGET);
		await sleep(200);
		await leave();
		await rest(page);
		expect(await oracleTopWord(page), "the jump landed").toBe(TARGET);
		await page.waitForTimeout(1000);
		expect(await saves(page), "leaving the jump's landing").toEqual([]);
	});

	test("I3: scroll keys save the word at each rest, once per rest", async ({ page }) => {
		await open(page);
		await page.locator(".lf-scroll").focus();
		const PRESSES = [
			["PageDown"],
			["Space"],
			["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"],
			["PageUp"],
		];
		for (const keys of PRESSES) {
			const count = (await saves(page)).length;
			const from = await oracleTopWord(page);
			const top = await scrollTop(page);
			await readingPace(page);
			for (const key of keys) await page.keyboard.press(key);
			// A key's smooth scroll starts a frame later; a rest before it would read the old quiet.
			await page.waitForFunction(
				(t) => (document.querySelector(".lf-scroll") as HTMLElement).scrollTop !== t,
				top,
			);
			await rest(page);
			const word = await oracleTopWord(page);
			expect(word, `${keys[0]} moved the view`).not.toBe(from);
			expect((await saves(page)).slice(count), `${keys[0]}: one save, at rest`).toEqual([
				{ word, source: "settle" },
			]);
			expect(await controllerWord(page)).toBe(word);
		}
	});

	test("I3b: a key that scrolls nothing, pressed as growth above is compensated, saves nothing and keeps the top line", async ({
		page,
	}) => {
		await open(page);
		await page.locator(".lf-scroll").focus();
		for (const key of ["Shift", "a", "Control"]) {
			await readingPace(page);
			await page.keyboard.press(key);
			await growAbove(page);
			await rest(page);
			expect(await oracleTopWord(page), `${key}: the top line stays`).toBe(START);
			expect(await saves(page), `${key}: nothing is saved`).toEqual([]);
		}
	});

	test("I6b: a jump during a fling's momentum keeps the jump target and drops the fling's window", async ({
		page,
	}) => {
		await open(page);
		const cdp = await touch(page);
		await readingPace(page);
		await fling(cdp, 900, { steps: 10 });
		await sleep(60);
		const moving = await page.evaluate(
			() => performance.now() - (window as unknown as LaneWindow).__lastScrollAt < 100,
		);
		expect(moving, "the jump comes while the momentum runs").toBe(true);
		await goTo(page, TARGET);
		await rest(page);
		await page.waitForTimeout(1500);
		await rest(page);
		expect(await keptWord(page), "the jump target is kept").toBe(TARGET);
		expect(await controllerWord(page), "the position stays the anchor").toBe(START);
		expect(await browseAnchor(page)).toBe(START);
		expect(await saves(page), "the fling's window was dropped: its rest saves nothing").toEqual([]);
	});

	test("I8: a highlight or a glossary jump puts its word on the top line and saves only when read from there", async ({
		page,
	}) => {
		await open(page, { decorate: 1 });
		const first = sectionStart(40, WORDS) + 2;
		// The harness marks highlight i at first + 6i and glossary name i at first + 3 + 15i.
		const marks: [string, number][] = [
			["highlight", first + 100 * 6],
			["glossary", first + 3 + 50 * 15],
		];
		for (const [label, word] of marks) {
			await goTo(page, word);
			await rest(page);
			expect(
				await page.evaluate(
					() => (window as unknown as HarnessWindow).harness.decorations?.rangeCount(40) ?? 0,
				),
				`${label}: the chapter is marked up`,
			).toBeGreaterThan(0);
			await expectOnTopLine(page, word, label);
			expect(await keptWord(page)).toBe(word);
			expect(await saves(page), `${label}: a jump saves nothing`).toEqual([]);
		}
		await readFromHere(page);
		expect(await saves(page)).toEqual([{ word: marks[1][1], source: "browse" }]);
	});

	const RELAYOUTS: [string, (page: Page) => Promise<unknown>][] = [
		["N1 a larger font", (page) => typography(page, { fontSizePx: 24 })],
		[
			"N1 line, letter and word spacing",
			(page) => typography(page, { lineHeight: 2, letterSpacing: 0.05, wordSpacing: 0.1 }),
		],
		[
			"N1 paragraph spacing and margins",
			(page) => typography(page, { paragraphSpacing: 1.6, marginPx: 32 }),
		],
		[
			"N1 another family, bold",
			(page) => typography(page, { fontFamily: "monospace", isBold: true }),
		],
		[
			"N2 a font size set without a relayout call",
			(page) =>
				page.evaluate(() => {
					(document.getElementById("host") as HTMLElement).style.fontSize = "15px";
				}),
		],
		["N3 a narrower window", (page) => page.setViewportSize({ width: 340, height: 800 })],
		["N3 rotation to landscape", (page) => page.setViewportSize({ width: 800, height: 390 })],
		["N3 rotation back", (page) => page.setViewportSize(PHONE)],
		[
			"N4 1 px shorter",
			(page) => page.setViewportSize({ width: PHONE.width, height: PHONE.height - 1 }),
		],
		[
			"N4 300 px shorter",
			(page) => page.setViewportSize({ width: PHONE.width, height: PHONE.height - 300 }),
		],
	];

	test("N1, N2, N3, N4: text settings, a change no relayout call announces, width, rotation and height shrinks keep the word on the top line and save nothing", async ({
		page,
	}) => {
		await open(page);
		for (const [label, change] of RELAYOUTS) {
			await change(page);
			await rest(page);
			await expectOnTopLine(page, START, label);
			expect(await oracleTopWord(page), `${label}: the top word stays`).toBe(START);
			expect(await saves(page), `${label}: nothing is saved`).toEqual([]);
			expect(await controllerWord(page)).toBe(START);
		}

		await page.setViewportSize(PHONE);
		const end = await readToTheEnd(page);
		for (const height of [PHONE.height - 1, PHONE.height - 300]) {
			await page.setViewportSize({ width: PHONE.width, height });
			await rest(page);
			expect(await oracleTopWord(page), `near the end, ${height} px: the top word stays`).toBe(end);
			expect(await saves(page), `near the end, ${height} px: nothing more is saved`).toHaveLength(
				1,
			);
		}
		expect(await controllerWord(page)).toBe(end);
	});

	test("C5: a 3000-word paragraph reopened mid-paragraph ×3 keeps the word on the top line and saves nothing", async ({
		page,
	}) => {
		const start = sectionStart(20, WORDS) + 2 + 1500;
		let top: number | null = null;
		for (let i = 0; i < 3; i++) {
			await openAnywhere(page, { para: WORDS, start });
			await page.waitForTimeout(500);
			await rest(page);
			await expectOnTopLine(page, start, `reopen ${i + 1}`);
			const now = await oracleTopWord(page);
			expect(now, `reopen ${i + 1}: the top line starts at or before the word`).toBeLessThanOrEqual(
				start,
			);
			top ??= now;
			expect(now, `reopen ${i + 1}: the same top line`).toBe(top);
			expect(await saves(page), `reopen ${i + 1} saves nothing`).toEqual([]);
			expect(await controllerWord(page)).toBe(start);
		}
	});

	test("C6: an empty or a two-word book opens without a throw and saves nothing", async ({
		page,
	}) => {
		const errors: Error[] = [];
		page.on("pageerror", (error) => errors.push(error));
		for (const sections of [0, 1]) {
			await openHarness(page, { sections, words: 0, start: 0 });
			await page.mouse.move(195, 400);
			await readingPace(page);
			await page.mouse.wheel(0, 600);
			await page.waitForTimeout(1000);
			expect(await saves(page), `${sections} sections: nothing is saved`).toEqual([]);
		}
		expect(errors.map((e) => e.message)).toEqual([]);
	});

	test("N8: a fractional font size at a 2.625 device pixel ratio, read on and reopened ×5, keeps the word on the top line and saves nothing", async ({
		browser,
		baseURL,
	}) => {
		const context = await browser.newContext({
			baseURL,
			viewport: PHONE,
			deviceScaleFactor: 2.625,
		});
		const page = await context.newPage();
		const params = { font: 17.3 };
		await openAnywhere(page, params);
		await page.mouse.move(195, 400);
		await readingPace(page);
		await page.mouse.wheel(0, 900);
		await rest(page);
		const saved = await expectSavedAtRest(page, "read on");
		for (let i = 0; i < 5; i++) {
			await openAnywhere(page, { ...params, start: saved });
			await page.waitForTimeout(300);
			await rest(page);
			await expectOnTopLine(page, saved, `reopen ${i + 1}`);
			expect(await oracleTopWord(page), `reopen ${i + 1}: the saved word starts the top line`).toBe(
				saved,
			);
			expect(await saves(page), `reopen ${i + 1} saves nothing`).toEqual([]);
		}
		await context.close();
	});
});
