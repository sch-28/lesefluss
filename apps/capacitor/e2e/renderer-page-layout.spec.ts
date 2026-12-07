import { expect, type Page, test } from "@playwright/test";
import {
	type HarnessWindow,
	openHarness,
	sectionStart,
	wordsOnPage,
} from "./helpers/layout-harness";

/** LESE-92.3: the page layout core on the synthetic book, every word read off the screen. */
const WORDS = 1500;

const harness = <T>(page: Page, read: (h: HarnessWindow["harness"]) => T) =>
	page.evaluate(`(${read})(window.harness)`) as Promise<T>;
const saves = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.saves.slice());
const frames = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** A minute per page, so the turns read as reading, not skimming (the browse detectors). */
const readOn = (page: Page) =>
	page.evaluate(() => (window as unknown as HarnessWindow).harness.clock.advance(60_000));

async function relayoutAtFont(page: Page, px: number) {
	await page.evaluate((size) => {
		(document.getElementById("host") as HTMLElement).style.fontSize = `${size}px`;
		(window as unknown as HarnessWindow).harness.layout.relayout();
	}, px);
	await frames(page);
}

/** Every heading on screen has the start of its next block below it in the same column, at least two lines of it. */
function headingsKeptWithNext(page: Page) {
	return page.evaluate(() => {
		const box = (document.querySelector(".lf-pages-clip") as HTMLElement).getBoundingClientRect();
		const bad: string[] = [];
		let moved = 0;
		for (const heading of document.querySelectorAll<HTMLElement>(
			".lf-chunk:not([hidden]) :is(h2, h3)",
		)) {
			const own = [...heading.getClientRects()];
			const next = heading.nextElementSibling as HTMLElement | null;
			if (!next || own.length === 0) continue;
			const last = own[own.length - 1];
			const mid = last.left + last.width / 2;
			if (mid < box.left || mid > box.right) continue;
			const first = next.getClientRects()[0];
			const lineHeight = Number.parseFloat(getComputedStyle(next).lineHeight);
			const sameColumn = Math.abs(first.left - last.left) < last.width / 2;
			const enoughLines = next.getClientRects().length === 1 || first.height >= 2 * lineHeight - 1;
			if (!sameColumn || !enoughLines) bad.push(heading.textContent ?? "");
			// The CSS break rules move a heading on without a mark: it then opens a column
			// while the block before it ends in the one before, a line or more above its foot.
			const before = heading.previousElementSibling?.getClientRects();
			const beforeEnd = before?.[before.length - 1];
			const leftRoomBehind =
				!!beforeEnd &&
				beforeEnd.left < own[0].left - own[0].width / 2 &&
				box.bottom - beforeEnd.bottom >= lineHeight;
			if (heading.style.breakBefore || leftRoomBehind) {
				moved++;
			}
		}
		return { bad, moved };
	});
}

test.describe("page layout", () => {
	test("turns forward and back over chunk and section ends skip and repeat no word and save the page's first word (ac-6)", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 390, height: 800 });
		const sections = 3;
		await openHarness(page, { mode: "page", anim: 0, sections, words: WORDS, chunk: 400 });
		await page.locator(".lf-pages").focus();

		const pages: number[][] = [await wordsOnPage(page)];
		const where = new Set<string>();
		for (let i = 0; i < 400; i++) {
			const at = await harness(page, (h) => h.layout.where());
			where.add(`${at.section}:${at.chunk}`);
			const before = (await saves(page)).length;
			await readOn(page);
			await page.keyboard.press("ArrowRight");
			await frames(page);
			const words = await wordsOnPage(page);
			if (words[0] === pages[pages.length - 1][0]) break;
			const done = await saves(page);
			expect(done.length).toBe(before + 1);
			expect(done[done.length - 1].word).toBe(words[0]);
			pages.push(words);
		}
		const read = pages.flat();
		expect(read).toEqual(Array.from({ length: sectionStart(sections, WORDS) }, (_, w) => w));
		expect(where.size).toBeGreaterThan(sections * 2);

		for (let k = pages.length - 2; k >= 0; k--) {
			await readOn(page);
			await page.keyboard.press("ArrowLeft");
			await frames(page);
			expect(await wordsOnPage(page)).toEqual(pages[k]);
			const done = await saves(page);
			expect(done[done.length - 1].word).toBe(pages[k][0]);
		}
	});

	test("a font change, resize or rotation shows the kept word and saves nothing (ac-1)", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 800 });
		const kept = sectionStart(2, WORDS) + 700;
		await openHarness(page, { mode: "page", anim: 0, sections: 4, words: WORDS, start: kept });
		await frames(page);
		expect(await wordsOnPage(page)).toContain(kept);

		for (const px of [24, 14, 30]) {
			await relayoutAtFont(page, px);
			expect(await wordsOnPage(page), `font ${px}`).toContain(kept);
		}
		for (const size of [
			{ width: 800, height: 390 },
			{ width: 1280, height: 800 },
			{ width: 390, height: 800 },
		]) {
			await page.setViewportSize(size);
			await frames(page);
			expect(await wordsOnPage(page), `${size.width}x${size.height}`).toContain(kept);
		}
		expect(await saves(page)).toEqual([]);
		expect(await harness(page, (h) => h.controller.word())).toBe(kept);
	});

	test("a heading that would end a column moves on with its first lines, saving nothing (ac-3)", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		let moved = 0;
		for (const width of [390, 1280]) {
			await page.setViewportSize({ width, height: 800 });
			await openHarness(page, { mode: "page", anim: 0, sections: 2, words: WORDS, subheads: 90 });
			for (const px of [16, 19, 23, 27]) {
				await relayoutAtFont(page, px);
				expect(await saves(page)).toEqual([]);
				const at = await harness(page, (h) => h.layout.where());
				for (let p = 0; p < at.pages * 3 && p < 60; p++) {
					const check = await headingsKeptWithNext(page);
					expect(check.bad, `${width}px wide, font ${px}, page ${p}`).toEqual([]);
					moved = Math.max(moved, check.moved);
					if (!(await harness(page, (h) => h.layout.turn(1)))) break;
					await frames(page);
				}
				await page.reload();
				await page.waitForSelector("body[data-ready='1']");
			}
		}
		expect(moved, "some heading had to move").toBeGreaterThan(0);
	});

	test("LESE-261: a jump next to a chunk boundary shows the same pages as turning there, and only a chunk's last page ends early", async ({
		page,
	}) => {
		test.setTimeout(180_000);
		await page.setViewportSize({ width: 390, height: 701 });
		await openHarness(page, { mode: "page", anim: 0, sections: 2, words: 6000 });
		const blankLines = () =>
			page.evaluate(() => {
				const box = document.querySelector(".lf-pages-clip")?.getBoundingClientRect();
				const root = document.querySelector(".lf-chunk:not([hidden])");
				if (!box || !root) return Number.NaN;
				const lineHeight = Number.parseFloat(getComputedStyle(root).lineHeight);
				let bottom = box.top;
				const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
				const range = document.createRange();
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					range.selectNodeContents(node);
					for (const rect of range.getClientRects()) {
						const mid = rect.left + rect.width / 2;
						if (mid >= box.left && mid <= box.right) bottom = Math.max(bottom, rect.bottom);
					}
				}
				return (box.bottom - bottom) / lineHeight;
			});

		type Turned = { words: number[]; chunk: number; isChunkEnd: boolean; blank: number };
		const turned: Turned[] = [];
		for (let i = 0; i < 200; i++) {
			const at = await harness(page, (h) => h.layout.where());
			if (at.section !== 0) break;
			turned.push({
				words: await wordsOnPage(page),
				chunk: at.chunk,
				isChunkEnd: at.page === at.pages - 1,
				blank: await blankLines(),
			});
			await harness(page, (h) => h.layout.turn(1));
			await frames(page);
		}
		const boundaries = turned.flatMap((p, k) =>
			k > 1 && k < turned.length - 1 && p.chunk !== turned[k - 1].chunk ? [k] : [],
		);
		expect(boundaries.length, "the chapter spans several chunks").toBeGreaterThan(1);
		for (const p of turned.filter((p) => !p.isChunkEnd))
			expect(p.blank, `page from w${p.words[0]} is full`).toBeLessThan(3);

		for (const k of boundaries) {
			for (const [target, at] of [
				[turned[k].words[3], k],
				[turned[k - 1].words[3], k - 1],
			]) {
				await page.evaluate(
					(w) =>
						(
							window as unknown as { harness: { api: { goToWord(word: number): void } } }
						).harness.api.goToWord(w),
					target,
				);
				await frames(page);
				expect(await wordsOnPage(page), `jump to w${target}`).toEqual(turned[at].words);
				expect(await blankLines()).toBeCloseTo(turned[at].blank, 1);
				await harness(page, (h) => h.layout.turn(-1));
				await frames(page);
				expect(await wordsOnPage(page), `the page before w${target}`).toEqual(turned[at - 1].words);
				await harness(page, (h) => h.layout.turn(1));
				await harness(page, (h) => h.layout.turn(1));
				await frames(page);
				expect(await wordsOnPage(page), `the page after w${target}`).toEqual(turned[at + 1].words);
			}
		}
	});

	test("with animation off (e-ink) a turn moves the page at once (ac-5)", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 800 });
		for (const anim of [0, 1]) {
			await openHarness(page, { mode: "page", anim, sections: 2, words: WORDS });
			await page.locator(".lf-pages").focus();
			await page.keyboard.press("ArrowRight");
			const strip = await page.evaluate(() => {
				const el = document.querySelector(".lf-pages .lf-reader") as HTMLElement;
				return {
					duration: getComputedStyle(el).transitionDuration,
					running: el.getAnimations().length,
				};
			});
			if (anim === 0) expect(strip).toEqual({ duration: "0s", running: 0 });
			else expect(strip.duration).toBe("0.2s");
		}
	});
});
