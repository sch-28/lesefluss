import { type CDPSession, expect, type Page } from "@playwright/test";
import { type HarnessWindow, openHarness } from "../helpers/layout-harness";
import type { PageBookFixture } from "../helpers/page-book-fixtures";
import { importAndOpen } from "../helpers/page-view-perf";
import { installOracle, oracleTopWord } from "./oracle";

export { sectionStart } from "../helpers/layout-harness";

export const PHONE = { width: 390, height: 800 };

const CENTER_X = PHONE.width / 2;

export const pageStrip = (page: Page) => page.getByTestId("reader-strip");

/** Imports a page book and opens it in Scroll, the webtoon strip. */
export async function openPageBookInScroll(page: Page, book: PageBookFixture): Promise<string> {
	const { bookId } = await importAndOpen(page, book, true);
	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "scroll"),
		bookId,
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(pageStrip(page)).toBeVisible({ timeout: 30_000 });
	return bookId;
}

/**
 * The layout harness with a long synthetic book (every word `w<index>`) and
 * the oracle installed. The book is generated on the page from the params.
 */
export async function openPositionHarness(page: Page, params: Record<string, string | number>) {
	await openHarness(page, params);
	await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
	await installOracle(page);
	await page.evaluate(() => {
		const w = window as unknown as { __lastScrollAt: number };
		w.__lastScrollAt = performance.now();
		document.addEventListener(
			"scroll",
			() => {
				w.__lastScrollAt = performance.now();
			},
			{ capture: true, passive: true },
		);
		const t = window as unknown as { __touchCancels: number };
		t.__touchCancels = 0;
		document.addEventListener("touchcancel", () => t.__touchCancels++, { capture: true });
	});
}

/**
 * Waits until nothing scrolled for `quietMs`, the controller has no settle on its way, no section
 * is being placed, and two frames were drawn. Input Playwright sent lands first: `mouse.wheel`
 * resolves before its scroll.
 */
export async function rest(page: Page, quietMs = 600) {
	await page.evaluate(async (quiet) => {
		const w = window as unknown as HarnessWindow & { __lastScrollAt: number };
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const deadline = performance.now() + 60_000;
		const busy = () =>
			performance.now() - w.__lastScrollAt < quiet || w.harness.controller.isSettling();
		while (busy() && performance.now() < deadline) await new Promise((r) => setTimeout(r, 50));
		await w.harness.layout.settled();
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	}, quietMs);
}

export type Saved = { word: number; source: string };

export const saves = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.saves.slice() as Saved[]);

export const controllerWord = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.controller.word());

/** Moves the controller's clock past the browse detector's reading pace, so the next move is reading. */
export const readingPace = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.clock.advance(45_000));

export async function touch(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
	return cdp;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A held drag of `distance` px upward (content moves up, the book goes forward) that lets go moving. */
export async function fling(cdp: CDPSession, distance: number, { from = 650, steps = 40 } = {}) {
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x: CENTER_X, y: from }],
	});
	for (let i = 1; i <= steps; i++) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x: CENTER_X, y: from - (distance * i) / steps }],
		});
		await wait(8);
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** A drag that stops, is held still for `holdMs`, and then ends by `end`. */
export async function dragAndHold(
	cdp: CDPSession,
	distance: number,
	holdMs: number,
	end: "touchEnd" | "touchCancel" = "touchEnd",
) {
	const from = 650;
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x: CENTER_X, y: from }],
	});
	for (let i = 1; i <= 20; i++) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x: CENTER_X, y: from - (distance * i) / 20 }],
		});
		await wait(16);
	}
	await wait(holdMs);
	await cdp.send("Input.dispatchTouchEvent", { type: end, touchPoints: [] });
}

/** A finger put down at `y` that stays down. */
export const touchDown = (cdp: CDPSession, y = 650) =>
	cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: CENTER_X, y }] });

/** The finger that is down moves from `fromY` to `toY` at 60 Hz. */
export async function touchMove(cdp: CDPSession, fromY: number, toY: number, steps = 15) {
	for (let i = 1; i <= steps; i++) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x: CENTER_X, y: fromY + ((toY - fromY) * i) / steps }],
		});
		await wait(16);
	}
}

export const touchUp = (cdp: CDPSession) =>
	cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

/** A finger put down and lifted without moving: during momentum it stops the scroll. */
export async function tap(cdp: CDPSession, holdMs = 150) {
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x: CENTER_X, y: 400 }],
	});
	await wait(holdMs);
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

export const scrollTop = (page: Page) =>
	page.evaluate(() => (document.querySelector(".lf-scroll") as HTMLElement).scrollTop);

export const touchCancels = (page: Page) =>
	page.evaluate(() => (window as unknown as { __touchCancels: number }).__touchCancels);

export const browseAnchor = (page: Page) =>
	page.evaluate(
		() =>
			(
				window as unknown as {
					harness: { controller: { browseAnchor(): { word: number } | null } };
				}
			).harness.controller.browseAnchor()?.word ?? null,
	);

/** The last save is the user's settle at the word at rest by the oracle, and the controller holds it. */
export async function expectSavedAtRest(page: Page, label: string) {
	const expected = await oracleTopWord(page);
	expect((await saves(page)).at(-1), `${label}: the last save is the word at rest`).toEqual({
		word: expected,
		source: "settle",
	});
	expect(await controllerWord(page), `${label}: the controller holds it`).toBe(expected);
	return expected;
}

/** After the rest, nothing scrolls and nothing more is saved. */
export async function expectStill(page: Page, ms = 1500) {
	const count = (await saves(page)).length;
	const top = await scrollTop(page);
	await page.waitForTimeout(ms);
	await rest(page);
	expect(await scrollTop(page), "nothing pulls the view").toBe(top);
	expect((await saves(page)).length, "nothing more is saved").toBe(count);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
