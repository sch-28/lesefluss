import { expect, type Page, test } from "@playwright/test";
import { type HarnessWindow, openHarness, sectionStart } from "./helpers/layout-harness";
import { atLeast, atMost, measured } from "./release-gate/metrics";

/**
 * LESE-258: the open and fling budgets on a book as a styled EPUB has it,
 * not the bare synthetic one: an inline mark on every eighth word, four images
 * a section, and highlights, search hits and glossary names on every section.
 */
const WORDS = 3000;
const BOOK = { words: WORDS, marks: 8, images: 4, decorate: 1 };

async function throttled(page: Page, rate: number) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate });
	return cdp;
}

for (const throttle of [1, 4] as const) {
	for (const mode of ["scroll", "page"] as const) {
		test(`a ${mode}-mode open of a styled book stays within the open budget at ${throttle}x CPU`, async ({
			page,
		}) => {
			test.setTimeout(120_000);
			await page.setViewportSize({ width: 390, height: 800 });
			await openHarness(page, { mode, sections: 1, words: 10 });
			const cdp = await throttled(page, throttle);
			await openHarness(page, { ...BOOK, mode, sections: 60, start: sectionStart(24, WORDS) });
			const openMs = measured(
				"openMs",
				throttle,
				await page.evaluate(() => (window as unknown as HarnessWindow).harness.opened),
			);
			await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify({ book: "styled", throttle, mode, openMs }),
			});
			expect(openMs).toBeLessThanOrEqual(atMost("openMs", throttle));
		});
	}

	test(`a fling through a styled book keeps the frame rate at ${throttle}x CPU`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 390, height: 800 });
		await openHarness(page, { ...BOOK, sections: 40, start: sectionStart(11, WORDS) - 300 });
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		const lastMounted = () =>
			page.evaluate(
				() =>
					(window as unknown as HarnessWindow).harness.layout.mountedSections().at(-1) as number,
			);
		const before = await lastMounted();
		const cdp = await throttled(page, throttle);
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
				book: "styled",
				throttle,
				medianFps,
				p95,
				longTasks: record.longTasks,
			}),
		});
		expect(await lastMounted()).toBeGreaterThan(before);
		expect(medianFps).toBeGreaterThanOrEqual(atLeast("flingFps", throttle));
		expect(p95).toBeLessThanOrEqual(atMost("flingFrameP95", throttle));
		expect(longTasks).toBeLessThanOrEqual(atMost("longTasks", throttle));
	});
}
