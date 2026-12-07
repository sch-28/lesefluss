import { expect } from "@playwright/test";
import { test } from "./helpers/framed-page";
import {
	firstVisibleWord,
	type HarnessWindow,
	openHarness,
	sectionStart,
	type TopShifts,
	topShiftTracker,
} from "./helpers/layout-harness";

/**
 * LESE-92.2 ac-3: scrolling down past the mounted-section cap trims sections
 * above at idle without moving the text on screen, at 60 fps and at 1 fps,
 * where a late shift would show (project memory: headless-misses-late-virtua-shifts).
 */
const CAP = 4;
const WORDS = 600;
const START_SECTION = 10;

for (const fps of [60, 1] as const) {
	test(`trims above past the cap and holds the top line at ${fps} fps${fps === 1 ? " @lowfps" : ""}`, async ({
		framedPage,
	}) => {
		test.setTimeout(fps === 1 ? 300_000 : 90_000);
		const { page, setFrameMs } = await framedPage({ viewport: { width: 390, height: 800 } });
		await openHarness(page, {
			sections: 40,
			words: WORDS,
			cap: CAP,
			start: sectionStart(START_SECTION, WORDS),
		});
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		expect(await firstVisibleWord(page)).toBe(sectionStart(START_SECTION, WORDS));
		await page.evaluate(topShiftTracker);
		const nodeCount = () => page.evaluate(() => document.getElementsByTagName("*").length);
		const mounted = () =>
			page.evaluate(
				() => (window as unknown as HarnessWindow).harness.layout.mountedSections() as number[],
			);
		if (fps === 1) setFrameMs(1000);

		await page.mouse.move(195, 400);
		const counts: number[] = [];
		const past = sectionStart(START_SECTION + 1.5 * CAP, WORDS);
		let top = 0;
		for (let step = 0; step < 60 && top < past; step++) {
			const ended = page.evaluate(
				() =>
					new Promise((resolve) => {
						const viewport = document.querySelector(".lf-scroll") as HTMLElement;
						viewport.addEventListener("scrollend", () => resolve(true), { once: true });
						setTimeout(() => resolve(false), 5000);
					}),
			);
			await page.mouse.wheel(0, 2400);
			await ended;
			await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
			await page.evaluate(
				() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
			);
			if ((await mounted()).length >= CAP) counts.push(await nodeCount());
			top = (await firstVisibleWord(page)) ?? 0;
		}

		const track = await page.evaluate(() => (window as unknown as { track: TopShifts }).track);
		expect(top).toBeGreaterThanOrEqual(past);
		expect(track.maxMounted).toBeLessThanOrEqual(CAP);
		expect(track.trims).toBeGreaterThan(0);
		expect(track.topChanges).toBeGreaterThan(0);
		expect(track.maxShift).toBeLessThanOrEqual(1);
		expect(counts.length).toBeGreaterThan(2);
		expect(Math.max(...counts.slice(1))).toBeLessThanOrEqual(counts[0] * 1.3);
	});
}
