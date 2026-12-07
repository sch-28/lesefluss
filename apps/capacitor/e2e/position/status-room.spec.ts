import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { openHarness, wordsOnPage } from "../helpers/layout-harness";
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
 * The status line's room (LESE-285): turning the line on or off takes or gives
 * back 1.25rem at the foot of the reader's room, so the book's host shrinks or
 * grows by it. That is a relayout like a window resize: the shown word stays,
 * the controller keeps it and nothing is saved. In pages the column breaks
 * move with the height, so the kept word stays on the page but the page may
 * start a few words earlier; a book opened after the toggle starts at its word.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;
const ROOM = "1.25rem";

const setRoom = (page: Page, isOn: boolean) =>
	page.evaluate(
		([on, room]) => {
			const host = document.getElementById("host") as HTMLElement;
			host.style.height = on ? `calc(100% - ${room})` : "";
		},
		[isOn, ROOM] as const,
	);

const framesDrawn = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

async function firstWordOnPage(page: Page) {
	const words = await wordsOnPage(page);
	expect(words.length, "the page shows words").toBeGreaterThan(0);
	return words[0];
}

test.describe("the status line's room", () => {
	test("scroll: on and off keep the top word and save nothing", async ({ page }) => {
		await page.setViewportSize(PHONE);
		await openPositionHarness(page, { sections: 60, words: WORDS, start: START, hints: 1 });
		expect(await oracleTopWord(page)).toBe(START);
		for (const isOn of [true, false, true, false]) {
			await setRoom(page, isOn);
			await rest(page);
			expect(await oracleTopWord(page), `line ${isOn ? "on" : "off"}: the top word`).toBe(START);
			expect(await controllerWord(page)).toBe(START);
		}
		expect(await saves(page), "a toggle saves nothing").toEqual([]);
	});

	for (const [label, viewport, columns] of [
		["phone", PHONE, 1],
		["1920 px, three columns", { width: 1920, height: 1080 }, 3],
	] as const) {
		test(`pages, ${label}: on and off keep the kept word on the page and save nothing`, async ({
			page,
		}) => {
			await page.setViewportSize(viewport);
			await openHarness(page, {
				mode: "page",
				sections: 60,
				words: WORDS,
				start: START,
				anim: 0,
				hints: 1,
			});
			await page.locator(".lf-pages").focus();
			for (let i = 0; i < 3; i++) {
				await readingPace(page);
				await page.keyboard.press("ArrowRight");
			}
			await framesDrawn(page);
			const shown = await page.evaluate(() =>
				Number(document.querySelector<HTMLElement>(".lf-chunk")?.style.columnCount || 1),
			);
			expect(shown, `${columns} column(s)`).toBe(columns);
			const kept = await controllerWord(page);
			const first = await firstWordOnPage(page);
			const count = (await saves(page)).length;
			for (const isOn of [true, false, true, false]) {
				await setRoom(page, isOn);
				await framesDrawn(page);
				const state = isOn ? "on" : "off";
				expect(await wordsOnPage(page), `line ${state}: the kept word is on the page`).toContain(
					kept,
				);
				expect(await controllerWord(page), `line ${state}: the controller keeps it`).toBe(kept);
			}
			expect((await saves(page)).length, "a toggle saves nothing").toBe(count);
			await setRoom(page, false);
			await framesDrawn(page);
			expect(await firstWordOnPage(page), "off again, the page is the one shown before").toBe(
				first,
			);
		});
	}
});
