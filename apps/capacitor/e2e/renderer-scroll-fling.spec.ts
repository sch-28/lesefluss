import { expect, test } from "@playwright/test";
import { type HarnessWindow, openHarness, sectionStart } from "./helpers/layout-harness";
import { atLeast, atMost, measured } from "./release-gate/metrics";

/**
 * LESE-92.2 ac-4: a fast compositor scroll through sections that append on the
 * way keeps the frame rate, at 1x and 4x CPU throttle, with no long task.
 * A synthesized touch gesture does not scroll headless Chromium, so the
 * gesture comes from the mouse source; it scrolls on the compositor the same way.
 */
const WORDS = 3000;

for (const throttle of [1, 4] as const) {
	test(`a fling while sections append keeps the frame rate at ${throttle}x CPU`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 390, height: 800 });
		await openHarness(page, { sections: 40, words: WORDS, start: sectionStart(11, WORDS) - 300 });
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
		const reach = () =>
			page.evaluate(() => {
				const h = (window as unknown as HarnessWindow).harness;
				return {
					last: h.layout.mountedSections().at(-1) as number,
					word: h.controller.kept().word,
					top: document.querySelector(".lf-scroll")?.scrollTop,
					mounted: h.layout.mountedSections().join(","),
				};
			});
		const before = await reach();
		await page.evaluate(() => {
			const record = { frames: [] as number[], longTasks: [] as number[] };
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) record.longTasks.push(entry.duration);
			}).observe({ type: "longtask" });
			const frame = (t: number) => {
				record.frames.push(t);
				requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
			(window as unknown as { record: typeof record }).record = record;
		});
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
			() => (window as unknown as { record: { frames: number[]; longTasks: number[] } }).record,
		);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
		const after = await reach();
		const gaps = record.frames
			.slice(1)
			.map((t, i) => t - record.frames[i])
			.sort((a, b) => a - b);
		const at = (q: number) => gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))];
		const medianFps = measured("flingFps", throttle, 1000 / at(0.5));
		const p95 = measured("flingFrameP95", throttle, at(0.95));
		const longTasks = measured(
			"longTasks",
			throttle,
			record.longTasks.filter((d) => d > 50).length,
		);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify({
				throttle,
				medianFps,
				p95,
				longTasks: record.longTasks,
				before,
				after,
			}),
		});
		expect(after.last).toBeGreaterThan(before.last);
		expect(medianFps).toBeGreaterThanOrEqual(atLeast("flingFps", throttle));
		expect(p95).toBeLessThanOrEqual(atMost("flingFrameP95", throttle));
		expect(longTasks).toBeLessThanOrEqual(atMost("longTasks", throttle));
	});
}
