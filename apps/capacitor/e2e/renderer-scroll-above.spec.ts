import { expect } from "@playwright/test";
import { test } from "./helpers/framed-page";
import {
	type HarnessWindow,
	openHarness,
	sectionStart,
	type TopShifts,
	topShiftTracker,
} from "./helpers/layout-harness";

/**
 * LESE-92.2 ac-2: at 1 fps, a section prepended above the viewport and a
 * block above that grows leave the text on screen where it was.
 */
const WORDS = 600;

const settled = (page: import("@playwright/test").Page) =>
	page.evaluate(async () => {
		await (window as unknown as HarnessWindow).harness.layout.settled();
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	});

test("content changing above the viewport moves the text at most 1 px at 1 fps @lowfps", async ({
	framedPage,
}) => {
	test.setTimeout(300_000);
	const { page, setFrameMs } = await framedPage({ viewport: { width: 390, height: 800 } });
	await openHarness(page, { sections: 40, words: WORDS, cap: 6, start: sectionStart(20, WORDS) });
	await settled(page);
	await page.evaluate(topShiftTracker);
	setFrameMs(1000);

	await page.mouse.move(195, 400);
	for (let step = 0; step < 4; step++) {
		const ended = page.evaluate(
			() =>
				new Promise((resolve) => {
					document
						.querySelector(".lf-scroll")
						?.addEventListener("scrollend", resolve, { once: true });
					setTimeout(resolve, 8000);
				}),
		);
		await page.mouse.wheel(0, -2400);
		await ended;
		await settled(page);
	}
	const track = await page.evaluate(() => (window as unknown as { track: TopShifts }).track);
	expect(track.prepends).toBeGreaterThan(0);
	expect(track.maxShift).toBeLessThanOrEqual(1);

	const grown = await page.evaluate(async () => {
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		const box = viewport.getBoundingClientRect();
		const caret = document.caretRangeFromPoint(box.left + box.width / 2, box.top + 40);
		if (!caret) return null;
		const top = () => {
			const range = document.createRange();
			range.setStart(caret.startContainer, caret.startOffset);
			range.setEnd(caret.startContainer, caret.startOffset + 1);
			return range.getBoundingClientRect().top;
		};
		const before = top();
		const above = [...document.querySelectorAll<HTMLElement>(".lf-section p")].findLast(
			(p) => p.getBoundingClientRect().bottom < box.top - 50,
		);
		if (!above) return null;
		above.style.paddingTop = "320px";
		// A rAF callback runs before that frame's ResizeObservers, so it reads the
		// frame before its fix-up; from the next frame on it reads what was painted.
		await new Promise((r) => requestAnimationFrame(r));
		const frames: number[] = [];
		for (let i = 0; i < 3; i++) {
			await new Promise((r) => requestAnimationFrame(r));
			frames.push(Math.abs(top() - before));
		}
		return frames;
	});
	expect(grown).not.toBeNull();
	expect(Math.max(...(grown ?? [99]))).toBeLessThanOrEqual(1);
});
