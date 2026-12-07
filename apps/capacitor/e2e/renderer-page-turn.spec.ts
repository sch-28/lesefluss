import { expect, type Page, test } from "@playwright/test";
import { type HarnessWindow, openHarness, wordsOnPage } from "./helpers/layout-harness";
import { atMost, measured } from "./release-gate/metrics";

/** LESE-92.19: page-turn speed (LESE-80.1 budgets) and the scroll-offset fallback for very wide chunks. */
const WORDS = 6000;

const harness = <T>(page: Page, read: (h: HarnessWindow["harness"]) => T) =>
	page.evaluate(`(${read})(window.harness)`) as Promise<T>;
const frames = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const moveMode = (page: Page) =>
	page.evaluate(() => (document.querySelector(".lf-pages-clip") as HTMLElement).dataset.move);

/**
 * 50 turns back to back, each timed from the turn to the task after the frame
 * that shows it (style, layout and paint included), through chunk and section ends.
 */
function turnFiftyPages(page: Page) {
	return page.evaluate(async () => {
		const { layout } = (window as unknown as HarnessWindow).harness;
		const longTasks: number[] = [];
		const observer = new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) longTasks.push(entry.duration);
		});
		observer.observe({ type: "longtask" });
		const painted = () =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => {
					const channel = new MessageChannel();
					channel.port1.onmessage = () => resolve();
					channel.port2.postMessage(null);
				}),
			);
		const turns: number[] = [];
		const where = new Set<string>();
		for (let i = 0; i < 50; i++) {
			const at = performance.now();
			layout.turn(1);
			await painted();
			turns.push(performance.now() - at);
			const w = layout.where();
			where.add(`${w.section}:${w.chunk}`);
		}
		await painted();
		await painted();
		observer.disconnect();
		return { turns, longTasks, places: where.size };
	});
}

for (const throttle of [1, 4] as const) {
	test(`50 quick turns in a long section stay within the page-turn budget at ${throttle}x CPU (ac-1)`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 390, height: 800 });
		await openHarness(page, { mode: "page", anim: 0, sections: 3, words: WORDS });
		await frames(page);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
		const record = await turnFiftyPages(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
		const sorted = [...record.turns].sort((a, b) => a - b);
		const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
		const p95 = measured("turnP95", throttle, at(0.95));
		const longTasks = measured(
			"longTasks",
			throttle,
			record.longTasks.filter((d) => d > 50).length,
		);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify({
				throttle,
				p50: at(0.5),
				p95: at(0.95),
				max: sorted.at(-1),
				longTasks: record.longTasks,
				places: record.places,
				move: await moveMode(page),
			}),
		});
		expect(record.places, "the turns crossed a chunk end").toBeGreaterThan(1);
		expect(await moveMode(page)).toBe("transform");
		expect(p95).toBeLessThanOrEqual(atMost("turnP95", throttle));
		expect(longTasks).toBeLessThanOrEqual(atMost("longTasks", throttle));
	});
}

test("a chunk wider than the transform limit turns by scroll offset and keeps the kept word over a relayout (ac-3)", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 390, height: 420 });
	await openHarness(page, { mode: "page", anim: 0, sections: 2, words: WORDS, chunk: WORDS });
	await frames(page);
	const width = await page.evaluate(
		() => (document.querySelector(".lf-chunk:not([hidden])") as HTMLElement).scrollWidth,
	);
	expect(width, "the chunk is past the limit").toBeGreaterThan(20_000);
	expect(await moveMode(page)).toBe("scroll");

	const shown: number[][] = [await wordsOnPage(page)];
	for (let i = 0; i < 12; i++) {
		// A minute per page reads as reading, so the turns move the kept word instead of browsing.
		await harness(page, (h) => {
			h.clock.advance(60_000);
			return h.layout.turn(1);
		});
		await frames(page);
		shown.push(await wordsOnPage(page));
	}
	const read = shown.flat();
	expect(read, "no word skipped or repeated").toEqual(
		Array.from({ length: read.length }, (_, w) => read[0] + w),
	);
	const strip = await page.evaluate(() => {
		const el = document.querySelector(".lf-pages .lf-reader") as HTMLElement;
		return { transform: getComputedStyle(el).transform, running: el.getAnimations().length };
	});
	expect(strip).toEqual({ transform: "none", running: 0 });

	const kept = await harness(page, (h) => h.controller.kept().word);
	expect(shown.at(-1)).toContain(kept);
	for (const size of [
		{ width: 420, height: 440 },
		{ width: 390, height: 420 },
	]) {
		await page.setViewportSize(size);
		await frames(page);
		await frames(page);
		expect(await moveMode(page)).toBe("scroll");
		expect(await wordsOnPage(page), `${size.width}x${size.height}`).toContain(kept);
	}
	await page.evaluate(() => {
		(document.getElementById("host") as HTMLElement).style.fontSize = "22px";
		(window as unknown as HarnessWindow).harness.layout.relayout();
	});
	await frames(page);
	expect(await wordsOnPage(page), "font 22").toContain(kept);
});
