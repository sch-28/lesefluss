import { expect, type Page, test } from "@playwright/test";
import {
	type HarnessWindow,
	openHarness,
	sectionStart,
	wordsOnPage,
} from "./helpers/layout-harness";

/**
 * LESE-92.26: the reading ruler is a band in the overlay layer over the
 * reading word's line (or lines). It follows the position the controller
 * holds and never moves the text, scrolls, turns a page or saves a position.
 * And a glossary badge on a column's first line hangs inside the page clip.
 */
const WORDS = 3000;
const SECTION = 12;
const START = sectionStart(SECTION, WORDS) + 300;

type Ruled = HarnessWindow & {
	harness: {
		overlays: {
			ruler: { setLines(lines: number | null): void; setReading(word: number): void };
			setBadges(badges: { word: number; color: string; initial: string }[]): void;
		};
		typography(change: Record<string, unknown>): void;
		controller: { jump(word: number): void; back(): void };
	};
};

const frames = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** The band's box, the reading word's line box and its line height, all by the DOM. */
const bandAndLine = (page: Page) =>
	page.evaluate(() => {
		const { harness } = window as unknown as Ruled;
		const word = harness.controller.word();
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		const token = new RegExp(`(^|\\s)w${word}(?=\\s|$)`);
		let line: DOMRect | null = null;
		let lineHeight = 0;
		for (let node = walker.nextNode(); node && !line; node = walker.nextNode()) {
			const match = token.exec(node.textContent ?? "");
			if (!match) continue;
			const range = document.createRange();
			const at = match.index + match[1].length;
			range.setStart(node, at);
			range.setEnd(node, at + `w${word}`.length);
			line = range.getClientRects()[0] ?? null;
			lineHeight = Number.parseFloat(getComputedStyle(node.parentElement as Element).lineHeight);
		}
		const band = document.querySelector<HTMLElement>(".lf-reader > .lf-ruler");
		const box = band && !band.hidden ? band.getBoundingClientRect() : null;
		return {
			word,
			line: line && { top: line.top, bottom: line.bottom, left: line.left, right: line.right },
			lineHeight,
			band: box && { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
			hidden: band?.getAttribute("aria-hidden"),
			outsideSections: !band?.closest(".lf-section"),
		};
	});

/** Every drawn word's box, to show the text did not move. */
const wordBoxes = (page: Page) =>
	page.evaluate(() =>
		[...document.querySelectorAll(".lf-section p")]
			.slice(0, 40)
			.map((p) => p.getBoundingClientRect())
			.map((r) => `${r.left},${r.top},${r.width},${r.height}`),
	);

async function expectBandOnLine(page: Page, lines: number, label: string) {
	const { line, band, lineHeight } = await bandAndLine(page);
	expect(line, `${label}: the reading word is laid out`).not.toBeNull();
	expect(band, `${label}: the band shows`).not.toBeNull();
	if (!line || !band) return;
	expect(band.top, `${label}: the band starts at or above the line`).toBeLessThanOrEqual(
		line.top + 1,
	);
	expect(band.bottom, `${label}: the band covers the line`).toBeGreaterThanOrEqual(line.bottom - 1);
	expect(band.left).toBeLessThanOrEqual(line.left + 1);
	expect(band.right).toBeGreaterThanOrEqual(line.right - 1);
	expect(
		Math.abs(band.bottom - band.top - lines * lineHeight),
		`${label}: ${lines} line(s) high`,
	).toBeLessThan(lineHeight * 0.6);
}

for (const mode of ["scroll", "page"] as const) {
	test.describe(`reading ruler (${mode})`, () => {
		test.use({ viewport: { width: 390, height: 800 } });

		test("follows the reading line over 1 to 3 lines; the text never moves and nothing saves", async ({
			page,
		}) => {
			await openHarness(page, {
				mode,
				sections: 30,
				words: WORDS,
				start: START,
				anim: 0,
				overlays: 1,
				ruler: 1,
			});
			await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled?.());
			await frames(page);
			const savesBefore = await page.evaluate(
				() => (window as unknown as HarnessWindow).harness.saves.length,
			);
			const before = await wordBoxes(page);
			await page.evaluate(() => (window as unknown as Ruled).harness.overlays.ruler.setLines(null));
			expect(await wordBoxes(page), "the ruler leaves every block where it was").toEqual(before);
			await page.evaluate(() => (window as unknown as Ruled).harness.overlays.ruler.setLines(1));

			const first = await bandAndLine(page);
			expect(first).toMatchObject({ word: START, hidden: "true", outsideSections: true });
			await expectBandOnLine(page, 1, "on open");
			for (const lines of [2, 3, 1]) {
				await page.evaluate(
					(n) => (window as unknown as Ruled).harness.overlays.ruler.setLines(n),
					lines,
				);
				await expectBandOnLine(page, lines, `${lines} lines`);
				expect(await wordBoxes(page)).toEqual(before);
			}

			await page.evaluate(() =>
				(window as unknown as Ruled).harness.typography({ fontSizePx: 24, lineHeight: 2 }),
			);
			await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled?.());
			await frames(page);
			await expectBandOnLine(page, 1, "after a font change");

			await page.evaluate(() => (window as unknown as Ruled).harness.overlays.ruler.setLines(null));
			expect((await bandAndLine(page)).band, "off hides the band").toBeNull();
			const after = await page.evaluate(() => {
				const { harness } = window as unknown as HarnessWindow;
				return { word: harness.controller.word(), saves: harness.saves.length };
			});
			expect(after, "the ruler neither moves nor saves the position").toEqual({
				word: START,
				saves: savesBefore,
			});
		});
	});
}

for (const mode of ["scroll", "page"] as const) {
	test(`reading ruler (${mode}): a browse away from the reading word stops dimming the view`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 800 });
		await openHarness(page, {
			mode,
			sections: 30,
			words: WORDS,
			start: START,
			anim: 0,
			overlays: 1,
			ruler: 1,
		});
		await frames(page);
		const away = () =>
			page.evaluate(() => document.querySelector(".lf-ruler")?.classList.contains("lf-ruler-away"));
		await expect.poll(away, { message: "on the reading word the band dims" }).toBe(false);
		await page.evaluate(
			(w) => (window as unknown as Ruled).harness.controller.jump(w),
			START + 900,
		);
		await expect.poll(away, { message: "browsing, the band is out of view" }).toBe(true);
		expect(
			await page.evaluate(() => (window as unknown as HarnessWindow).harness.controller.word()),
		).toBe(START);
		await page.evaluate(() => (window as unknown as Ruled).harness.controller.back());
		await expect.poll(away, { message: "back on the reading word" }).toBe(false);
	});
}

test.describe("reading ruler follows the position", () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test("page: a turn moves the band to the new page's reading line", async ({ page }) => {
		await openHarness(page, {
			mode: "page",
			sections: 30,
			words: WORDS,
			start: START,
			anim: 0,
			overlays: 1,
			ruler: 2,
		});
		await frames(page);
		await expectBandOnLine(page, 2, "first spread");
		await page.locator(".lf-pages").focus();
		await page.keyboard.press("ArrowRight");
		await frames(page);
		await expect
			.poll(async () => (await bandAndLine(page)).word, { message: "the turn moved the position" })
			.toBeGreaterThan(START);
		await expectBandOnLine(page, 2, "after a turn");
		const clip = await page.evaluate(() =>
			document.querySelector(".lf-pages-clip")?.getBoundingClientRect().toJSON(),
		);
		const { band } = await bandAndLine(page);
		expect(band && clip && band.left >= clip.left - 1 && band.right <= clip.right + 1).toBe(true);
	});

	test("page: on a spread the band marks and dims the reading word's page only", async ({
		page,
	}) => {
		await openHarness(page, {
			mode: "page",
			sections: 30,
			words: WORDS,
			start: START,
			anim: 0,
			overlays: 1,
			ruler: 1,
		});
		await frames(page);
		await expectBandOnLine(page, 1, "spread");
		const { band, clip, cut } = await page.evaluate(() => {
			const el = document.querySelector<HTMLElement>(".lf-reader > .lf-ruler");
			return {
				band: el?.getBoundingClientRect().toJSON(),
				clip: document.querySelector(".lf-pages-clip")?.getBoundingClientRect().toJSON(),
				cut: el ? getComputedStyle(el).clipPath : "",
			};
		});
		expect(band && clip && band.width < clip.width / 2, "one page wide").toBe(true);
		expect(cut, "the dimming shadow is cut to the band's page").toMatch(/^inset\(/);
	});

	test("scroll: a scroll carries the band with the text, without a rewrite", async ({ page }) => {
		await openHarness(page, { sections: 30, words: WORDS, start: START, overlays: 1, ruler: 1 });
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		await frames(page);
		const offset = async () => {
			const { band, line } = await bandAndLine(page);
			return band && line ? Math.round(band.top - line.top) : null;
		};
		await expect
			.poll(() => page.evaluate(() => document.querySelector(".lf-ruler.lf-ruler-away")))
			.toBeNull();
		const atRest = await offset();
		expect(atRest, "the band shows on its line").not.toBeNull();
		const writes = await page.evaluate(async () => {
			let count = 0;
			const band = document.querySelector(".lf-ruler") as Element;
			new MutationObserver((records) => {
				count += records.length;
			}).observe(band, { attributes: true });
			const viewport = document.querySelector(".lf-scroll") as HTMLElement;
			for (let i = 0; i < 10; i++) {
				viewport.scrollTop -= 5;
				await new Promise((r) => requestAnimationFrame(r));
			}
			return count;
		});
		expect(writes, "a small scroll keeps the band's styles").toBe(0);
		expect(await offset(), "the band moved with its line").toBe(atRest);
	});
});

test.describe("glossary badge on a column's first line", () => {
	test.use({ viewport: { width: 390, height: 800 } });

	test("page: the badge hangs inside the page clip", async ({ page }) => {
		await openHarness(page, {
			mode: "page",
			sections: 30,
			words: WORDS,
			start: START,
			anim: 0,
			overlays: 1,
		});
		await frames(page);
		const [word] = await wordsOnPage(page);
		await page.evaluate(
			(w) =>
				(window as unknown as Ruled).harness.overlays.setBadges([
					{ word: w, color: "firebrick", initial: "A" },
				]),
			word,
		);
		const placed = await page.evaluate(() => {
			const badge = document.querySelector<HTMLElement>(".lf-overlays .lf-badge");
			const clip = document.querySelector(".lf-pages-clip")?.getBoundingClientRect();
			const box = badge?.getBoundingClientRect();
			return {
				low: badge?.classList.contains("lf-badge-low"),
				start: badge?.classList.contains("lf-badge-start"),
				inside:
					!!box &&
					!!clip &&
					box.top >= clip.top - 0.5 &&
					box.left >= clip.left - 0.5 &&
					box.height > 0,
			};
		});
		expect(placed, "the page's first word starts a column's first line (LESE-275)").toEqual({
			low: true,
			start: true,
			inside: true,
		});
	});
});
