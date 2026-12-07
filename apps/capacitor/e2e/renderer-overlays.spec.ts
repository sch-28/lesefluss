import { expect, type Page, test } from "@playwright/test";
import { type HarnessWindow, openHarness, sectionStart } from "./helpers/layout-harness";

/**
 * LESE-92.5: glossary badges and the goal line are positioned elements in a
 * layer outside every section, placed once per layout: they sit on their words
 * after a relayout and a page turn, and a scroll moves them without a rewrite.
 */
const WORDS = 3000;
const SECTION = 20;
const BADGE_WORD = sectionStart(SECTION, WORDS) + 42;
const GOAL_WORD = sectionStart(SECTION, WORDS) + 200;

type Overlaid = HarnessWindow & {
	harness: { typography(change: Record<string, unknown>): void };
};

/** The badge's box and its word's first box, both by the DOM. */
const badgeAndWord = (page: Page, word: number) =>
	page.evaluate((w) => {
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
		let wordRect: DOMRect | null = null;
		for (let node = walker.nextNode(); node && !wordRect; node = walker.nextNode()) {
			const match = token.exec(node.textContent ?? "");
			if (!match) continue;
			const range = document.createRange();
			const at = match.index + match[1].length;
			range.setStart(node, at);
			range.setEnd(node, at + `w${w}`.length);
			wordRect = range.getClientRects()[0] ?? null;
		}
		const origin = (document.querySelector(".lf-reader") as HTMLElement).getBoundingClientRect();
		// The badge's anchor before its centring transform, in viewport coordinates.
		const near = [...document.querySelectorAll<HTMLElement>(".lf-overlays .lf-badge")]
			.map((b) => ({ left: origin.left + b.offsetLeft, top: origin.top + b.offsetTop }))
			.filter((r) => wordRect && Math.abs(r.top - wordRect.top) < 40);
		return { word: wordRect && { left: wordRect.left, top: wordRect.top }, badge: near[0] };
	}, word);

async function expectBadgeOnWord(page: Page, label: string) {
	const { word, badge } = await badgeAndWord(page, BADGE_WORD);
	expect(word, `${label}: the badge's word is laid out`).not.toBeNull();
	expect(badge, `${label}: a badge sits by its word`).toBeTruthy();
	if (!word || !badge) return;
	expect(Math.abs(badge.left - word.left), label).toBeLessThan(1);
	expect(Math.abs(badge.top - word.top), label).toBeLessThan(1);
}

const goalAndBlock = (page: Page) =>
	page.evaluate(() => {
		const goal = document.querySelector<HTMLElement>(".lf-overlays .lf-goal");
		if (!goal) return null;
		const box = goal.getBoundingClientRect();
		const p = [...document.querySelectorAll<HTMLElement>(".lf-section p")].find(
			(el) => Math.abs(el.getBoundingClientRect().bottom - box.top) < 1,
		);
		return { top: box.top, width: box.width, blockWidth: p?.getBoundingClientRect().width ?? null };
	});

const frames = (page: Page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

test.describe("reader overlays", () => {
	test.use({ viewport: { width: 390, height: 800 } });

	test("scroll: badges and the goal line follow a relayout; a scroll does not rewrite them", async ({
		page,
	}) => {
		await openHarness(page, {
			sections: 40,
			words: WORDS,
			start: sectionStart(SECTION, WORDS),
			overlays: 1,
			goal: GOAL_WORD,
		});
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		const layer = await page.evaluate(() => {
			const el = document.querySelector(".lf-overlays");
			return {
				outsideSections: !el?.closest(".lf-section"),
				nonCanonical: el?.hasAttribute("data-nc"),
				hidden: el?.getAttribute("aria-hidden"),
			};
		});
		expect(layer).toEqual({ outsideSections: true, nonCanonical: true, hidden: "true" });
		await expectBadgeOnWord(page, "first layout");
		const goal = await goalAndBlock(page);
		expect(goal?.blockWidth, "the goal line sits under its paragraph's last line").toBeTruthy();
		expect(goal?.width).toBeCloseTo(goal?.blockWidth ?? 0, 0);

		await page.evaluate(() =>
			(window as unknown as Overlaid).harness.typography({ fontSizePx: 26, lineHeight: 2.2 }),
		);
		await page.evaluate(() => (window as unknown as HarnessWindow).harness.layout.settled());
		await frames(page);
		await expectBadgeOnWord(page, "after a font change");
		expect(
			(await goalAndBlock(page))?.blockWidth,
			"the goal line moved with its block",
		).toBeTruthy();

		const writes = await page.evaluate(async () => {
			let count = 0;
			const layer = document.querySelector(".lf-overlays") as Element;
			new MutationObserver((records) => {
				count += records.length;
			}).observe(layer, { childList: true, subtree: true, attributes: true });
			const viewport = document.querySelector(".lf-scroll") as HTMLElement;
			for (let i = 0; i < 20; i++) {
				viewport.scrollTop += 7;
				await new Promise((r) => requestAnimationFrame(r));
			}
			return count;
		});
		expect(writes, "a scroll within the mounted sections never rewrites the layer").toBe(0);
		await expectBadgeOnWord(page, "after a scroll");
	});

	test("page: the badge sits on its word after page turns and a relayout", async ({ page }) => {
		await openHarness(page, {
			mode: "page",
			sections: 40,
			words: WORDS,
			start: BADGE_WORD - 10,
			anim: 0,
			overlays: 1,
		});
		await frames(page);
		await expectBadgeOnWord(page, "first page");
		await page.locator(".lf-pages").focus();
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowLeft");
		await frames(page);
		await expectBadgeOnWord(page, "turned forward and back");
		await page.evaluate(() =>
			(window as unknown as Overlaid).harness.typography({ fontSizePx: 22, marginPx: 30 }),
		);
		await frames(page);
		await expectBadgeOnWord(page, "after a font change");
		const inLayer = await page.evaluate(
			() => document.querySelector(".lf-reader > .lf-overlays") !== null,
		);
		expect(inLayer, "the layer survives a section placement").toBe(true);
	});
});
