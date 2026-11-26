import { expect, test } from "@playwright/test";
import {
	firstVisibleWord,
	type HarnessWindow,
	openHarness,
	sectionStart,
} from "./helpers/layout-harness";
import { atLeast, atMost, measured } from "./release-gate/metrics";

/**
 * LESE-92.4 ac-1: with 500 highlights, 100 search hits and 200 glossary names
 * in every section, a fling that appends and trims sections keeps the frame
 * rate, adds no long task, and never mutates the text DOM; the active word
 * moves every frame meanwhile.
 */
const WORDS = 3000;

for (const throttle of [1, 4] as const) {
	test(`a decorated fling keeps the frame rate at ${throttle}x CPU and leaves the text DOM alone`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 390, height: 800 });
		await openHarness(page, {
			sections: 40,
			words: WORDS,
			start: sectionStart(11, WORDS) - 300,
			decorate: 1,
		});
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		const ranges = await page.evaluate(() => {
			const h = (window as unknown as HarnessWindow).harness;
			return h.decorations?.rangeCount(h.layout.mountedSections()[0]);
		});
		expect(ranges).toBeGreaterThanOrEqual(800);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
		await page.evaluate(() => {
			const h = (window as unknown as HarnessWindow).harness;
			const record = { frames: [] as number[], longTasks: [] as number[], textMutations: 0 };
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) record.longTasks.push(entry.duration);
			}).observe({ type: "longtask" });
			new MutationObserver((records) => {
				for (const r of records) {
					if (
						(r.target as Element).closest?.(".lf-section") ||
						r.target.parentElement?.closest(".lf-section")
					) {
						record.textMutations++;
					}
				}
			}).observe(document.body, {
				subtree: true,
				childList: true,
				characterData: true,
				attributes: true,
			});
			const frame = (t: number) => {
				record.frames.push(t);
				h.decorations?.setActiveWord(h.controller.word());
				requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
			(window as unknown as { record: typeof record }).record = record;
		});
		const before = await page.evaluate(
			() => (window as unknown as HarnessWindow).harness.layout.mountedSections().at(-1) as number,
		);
		for (let i = 0; i < 8; i++) {
			await cdp.send("Input.synthesizeScrollGesture", {
				x: 195,
				y: 700,
				yDistance: -3000,
				repeatCount: 1,
				speed: 6000,
				gestureSourceType: "mouse",
			});
		}
		const record = await page.evaluate(
			() =>
				(
					window as unknown as {
						record: { frames: number[]; longTasks: number[]; textMutations: number };
					}
				).record,
		);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
		const after = await page.evaluate(() => {
			const h = (window as unknown as HarnessWindow).harness;
			const mounted = h.layout.mountedSections() as number[];
			return {
				last: mounted.at(-1) as number,
				counts: mounted.map((s) => h.decorations?.rangeCount(s)),
				total: h.decorations?.rangeCount(),
			};
		});
		const gaps = record.frames
			.slice(1)
			.map((t, i) => t - record.frames[i])
			.sort((a, b) => a - b);
		const medianFps = measured("flingFps", throttle, 1000 / gaps[Math.floor(gaps.length / 2)]);
		const longTasks = measured(
			"longTasks",
			throttle,
			record.longTasks.filter((d) => d > 50).length,
		);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify({ throttle, medianFps, longTasks: record.longTasks, after }),
		});
		expect(after.last).toBeGreaterThan(before);
		expect(after.total).toBe(after.counts.reduce((a, b) => (a ?? 0) + (b ?? 0), 0));
		expect(record.textMutations).toBe(0);
		expect(medianFps).toBeGreaterThanOrEqual(atLeast("flingFps", throttle));
		expect(longTasks).toBeLessThanOrEqual(atMost("longTasks", throttle));
	});
}

/** LESE-92.6 ac-3 and ac-4: wheel paging, and a selection dragged past the page edge. */
test.describe("page input", () => {
	test.beforeEach(async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 700 });
		await openHarness(page, { mode: "page", sections: 4, words: 1500, anim: 0, input: 1 });
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
		);
	});

	test("one wheel gesture turns one page, either way", async ({ page }) => {
		const first = await firstVisibleWord(page);
		await page.mouse.move(195, 350);
		for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 60);
		await expect.poll(() => firstVisibleWord(page)).not.toBe(first);
		const second = await firstVisibleWord(page);
		await page.waitForTimeout(400);
		expect(await firstVisibleWord(page)).toBe(second);
		await page.mouse.wheel(0, -120);
		await expect.poll(() => firstVisibleWord(page)).toBe(first);
	});

	test("a selection held at the page edge turns the page and extends onto it, saving nothing (LESE-274)", async ({
		page,
	}) => {
		const startWord = (await firstVisibleWord(page)) as number;
		const harness = () =>
			page.evaluate(() => {
				const h = (window as unknown as HarnessWindow).harness;
				return { saves: h.saves.length, kept: h.controller.word() };
			});
		const before = await harness();
		const clip = await page.evaluate(() => {
			const r = document.querySelector(".lf-pages-clip")?.getBoundingClientRect() as DOMRect;
			return { right: r.right, bottom: r.bottom };
		});
		await page.mouse.move(40, 60);
		await page.mouse.down();
		await page.mouse.move(200, 300, { steps: 5 });
		await page.mouse.move(clip.right - 6, 300, { steps: 5 });
		await page.waitForTimeout(700);
		const turned = await firstVisibleWord(page);
		expect(turned).not.toBe(startWord);
		await page.mouse.move(120, 200, { steps: 3 });
		await page.mouse.up();
		await expect
			.poll(() =>
				page.evaluate(() => (window as unknown as HarnessWindow).harness.selections.at(-1)),
			)
			.toMatchObject({ start: startWord });
		const selection = await page.evaluate(
			() => (window as unknown as HarnessWindow).harness.selections.at(-1) as { end: number },
		);
		expect(selection.end).toBeGreaterThan(turned as number);
		expect(await harness(), "N9c: the quiet turn saves no position and moves no kept word").toEqual(
			before,
		);
	});
});
