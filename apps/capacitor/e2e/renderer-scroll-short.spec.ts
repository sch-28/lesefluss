import { expect } from "@playwright/test";
import { test } from "./helpers/framed-page";
import {
	firstVisibleWord,
	type HarnessWindow,
	openHarness,
	sectionStart,
} from "./helpers/layout-harness";

/**
 * LESE-92.2 review: at the cap, short sections (under two viewports) once made
 * the scroll layout trim one side, refill it, trim the other and so on forever
 * at idle. Once settled, the mounted sections must stay put.
 */
const CAP = 4;

for (const words of [60, 100, 150, 250, 400]) {
	test(`settles at the cap with ${words}-word sections`, async ({ framedPage }) => {
		const { page } = await framedPage({ viewport: { width: 390, height: 800 } });
		await openHarness(page, {
			sections: 60,
			words,
			cap: CAP,
			start: sectionStart(30, words),
		});
		const settledWithin = (ms: number) =>
			page.evaluate(
				(limit) =>
					Promise.race([
						(window as unknown as HarnessWindow).harness.layout.settled().then(() => true),
						new Promise<boolean>((r) => setTimeout(() => r(false), limit)),
					]),
				ms,
			);
		expect(await settledWithin(5000)).toBe(true);
		const changes = await page.evaluate(
			() =>
				new Promise<number>((resolve) => {
					let count = 0;
					const flow = document.querySelector(".lf-reader") as HTMLElement;
					const observer = new MutationObserver((records) => {
						count += records.length;
					});
					observer.observe(flow, { childList: true });
					setTimeout(() => {
						observer.disconnect();
						resolve(count);
					}, 1000);
				}),
		);
		expect(changes).toBe(0);
		const mounted = await page.evaluate(() =>
			(window as unknown as HarnessWindow).harness.layout.mountedSections(),
		);
		expect(mounted.length).toBeLessThanOrEqual(CAP + 8);
	});
}

/** The cap, counted in sections, must not wall the reader in when sections are short. */
for (const words of [60, 100]) {
	test(`scrolls past the cap both ways with ${words}-word sections`, async ({ framedPage }) => {
		test.setTimeout(120_000);
		const { page } = await framedPage({ viewport: { width: 390, height: 800 } });
		await openHarness(page, { sections: 60, words, cap: CAP, start: sectionStart(30, words) });
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		await page.mouse.move(195, 400);
		const scrollUntil = async (dy: number, done: (word: number) => boolean) => {
			let word = (await firstVisibleWord(page)) ?? 0;
			for (let step = 0; step < 40 && !done(word); step++) {
				const ended = page.evaluate(
					() =>
						new Promise((resolve) => {
							const viewport = document.querySelector(".lf-scroll") as HTMLElement;
							viewport.addEventListener("scrollend", () => resolve(true), { once: true });
							setTimeout(() => resolve(false), 3000);
						}),
				);
				await page.mouse.wheel(0, dy);
				await ended;
				await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
				word = (await firstVisibleWord(page)) ?? word;
			}
			return word;
		};
		const down = sectionStart(30 + 3 * CAP, words);
		expect(await scrollUntil(1200, (w) => w >= down)).toBeGreaterThanOrEqual(down);
		const up = sectionStart(30 - 3 * CAP, words);
		expect(await scrollUntil(-1200, (w) => w <= up)).toBeLessThanOrEqual(up);
	});
}
