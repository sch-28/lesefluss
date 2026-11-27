import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type HarnessWindow, openHarness } from "../helpers/layout-harness";
import {
	controllerWord,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	sectionStart,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * Search, contents and scrub jumps on the new reader (LESE-92.14): each is a
 * jump preview through the reader interface, so the saved word stays the one
 * read before the jump until the user reads on at the target.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;

type JumpWindow = HarnessWindow & {
	harness: {
		api: { goToWord(word: number): void };
		chapters: { title: string; startWord: number }[];
		search(query: string): { spans: { start: number; end: number }[] } | null;
		controller: {
			flush(): Promise<boolean>;
			browseAnchor(): { word: number } | null;
			back(): void;
			readFromHere(): void;
		};
		playback: {
			rsvp: { enter(): void; exit(): void };
			voice: { starting(): void; stop(): void };
		};
		decorations: { set(group: "search", spans: { start: number; end: number }[]): void } | null;
		layout: { relayout(): void };
	};
};

/** The page layout has no lazy sections to settle: its slide's end is enough. */
async function open(page: Page, start = START, mode = "scroll") {
	const params = { sections: 60, words: WORDS, start, mode };
	if (mode === "scroll") return openPositionHarness(page, params);
	await openHarness(page, params);
	await page.waitForTimeout(700);
}

const harness = (page: Page, call: (h: JumpWindow["harness"]) => void) =>
	page.evaluate(`(${call})(window.harness)`);

const goTo = (page: Page, word: number) =>
	page.evaluate((w) => (window as unknown as JumpWindow).harness.api.goToWord(w), word);

/** The word the search modal's first match of `query` marks. */
const hitStart = (page: Page, query: string, index = 0) =>
	page.evaluate(
		([q, i]) =>
			(window as unknown as JumpWindow).harness.search(q as string)?.spans[i as number].start,
		[query, index] as const,
	);

/** Leaving flushes the writer; the reader opens again at the last word it saved. */
async function leaveAndReopen(page: Page, mode = "scroll") {
	await page.evaluate(() => (window as unknown as JumpWindow).harness.controller.flush());
	const saved = (await saves(page)).at(-1)?.word ?? START;
	await open(page, saved, mode);
	return saved;
}

/** Reads on from where the view is: four reading-paced scrolls, as the browse detector wants. */
async function readOn(page: Page) {
	await page.mouse.move(195, 400);
	for (let i = 0; i < 4; i++) {
		await readingPace(page);
		await page.mouse.wheel(0, 160);
		await rest(page);
	}
}

const isOnScreen = (page: Page, word: number) =>
	page.evaluate((w) => {
		const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const match = token.exec(node.textContent ?? "");
			if (!match) continue;
			const range = document.createRange();
			const at = match.index + match[1].length;
			range.setStart(node, at);
			range.setEnd(node, at + `w${w}`.length);
			const box = range.getClientRects()[0];
			// A jump puts the word's line at the top, up to a sub-pixel above it.
			if (
				box &&
				box.left >= 0 &&
				box.right <= innerWidth &&
				box.top >= -2 &&
				box.bottom <= innerHeight
			)
				return true;
		}
		return false;
	}, word);

test.describe("jumps on the new reader", () => {
	test.use({ viewport: PHONE, hasTouch: true });

	test("J1: a search jump and a step to the next hit save nothing; reopened, the reader is at the pre-jump word", async ({
		page,
	}) => {
		await open(page);
		const first = await hitStart(page, `w${START + 9000} `);
		expect(first).toBe(START + 9000);
		await goTo(page, START + 9000);
		await rest(page);
		expect(await isOnScreen(page, START + 9000), "the hit is on screen").toBe(true);
		expect(START + 9000 - (await oracleTopWord(page)), "on the top line").toBeLessThan(15);
		const next = await hitStart(page, `w${START + 12000} `);
		await goTo(page, next ?? 0);
		await rest(page);
		expect(await isOnScreen(page, START + 12000), "the next hit is on screen").toBe(true);
		expect(await saves(page), "a jump preview saves nothing").toEqual([]);
		expect(await controllerWord(page)).toBe(START);

		expect(await leaveAndReopen(page)).toBe(START);
		expect(await oracleTopWord(page), "reopened at the word read before the search").toBe(START);
	});

	test("I17, J2: a search jump, then reading on at reading pace past the resume threshold saves the word read to, and the reader reopens there", async ({
		page,
	}) => {
		await open(page);
		const target = START + 9000;
		await goTo(page, target);
		await rest(page);
		await readOn(page);
		const word = await oracleTopWord(page);
		expect(word, "read on past the hit").toBeGreaterThan(target);
		expect(word - target, "but only a few lines").toBeLessThan(200);
		const log = await saves(page);
		expect(log.at(-1)?.word, "the word read on to is saved").toBe(word);

		expect(await leaveAndReopen(page)).toBe(word);
		expect(await oracleTopWord(page)).toBe(word);
	});

	test("I17: a contents jump, then a quick scroll follows at once and saves nothing, and Back returns to the pre-jump word", async ({
		page,
	}) => {
		await open(page);
		const chapter = sectionStart(40, WORDS);
		await goTo(page, chapter);
		await rest(page);
		await page.mouse.move(195, 400);
		for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 600);
		await rest(page);
		expect((await oracleTopWord(page)) - chapter, "the scroll moved the view on").toBeGreaterThan(
			0,
		);
		expect(await saves(page), "a quick scroll after a jump saves nothing").toEqual([]);
		expect(await controllerWord(page), "the reading position is the pre-jump word").toBe(START);

		await harness(page, (h) => h.controller.back());
		await rest(page);
		expect(await oracleTopWord(page), "Back shows the pre-jump word").toBe(START);
		expect(await saves(page), "Back saves nothing").toEqual([]);
	});

	test("I17: a search jump, then Read from here saves the target, and the reader reopens there", async ({
		page,
	}) => {
		await open(page);
		const target = START + 9000;
		await goTo(page, target);
		await rest(page);
		await harness(page, (h) => h.controller.readFromHere());
		expect(await saves(page)).toEqual([{ word: target, source: "browse" }]);
		expect(await leaveAndReopen(page)).toBe(target);
	});

	test("I17, M7: a jump, then an RSVP or a Listen start saves the jump target", async ({
		page,
	}) => {
		await open(page);
		await goTo(page, START + 9000);
		await rest(page);
		await harness(page, (h) => h.playback.rsvp.enter());
		expect((await saves(page)).at(-1), "RSVP starts from the jump").toEqual({
			word: START + 9000,
			source: "browse",
		});
		await harness(page, (h) => h.playback.rsvp.exit());
		await rest(page);

		await goTo(page, START + 12000);
		await rest(page);
		await harness(page, (h) => h.playback.voice.starting());
		expect((await saves(page)).at(-1), "Listen starts from the jump").toEqual({
			word: START + 12000,
			source: "browse",
		});
		await harness(page, (h) => h.playback.voice.stop());
	});

	test("J3: a contents jump shows the chapter's first word and saves nothing; reopened, the reader is at the pre-jump word", async ({
		page,
	}) => {
		await open(page);
		const chapter = await page.evaluate(
			() => (window as unknown as JumpWindow).harness.chapters[40],
		);
		expect(chapter.title).toBe("Chapter 41");
		expect(chapter.startWord).toBe(sectionStart(40, WORDS));
		await goTo(page, chapter.startWord);
		await rest(page);
		expect(await isOnScreen(page, chapter.startWord), "the heading's first word").toBe(true);
		expect(await isOnScreen(page, chapter.startWord + 2), "and the text after it").toBe(true);
		expect(await saves(page)).toEqual([]);

		expect(await leaveAndReopen(page)).toBe(START);
		expect(await oracleTopWord(page)).toBe(START);
	});

	test("I6: a contents jump to a chapter heading holds the heading item at the top ±2 px for 3 s; Read from here saves the chapter's first word", async ({
		page,
	}) => {
		await open(page);
		const chapter = await page.evaluate(
			() => (window as unknown as JumpWindow).harness.chapters[40],
		);
		await goTo(page, chapter.startWord);
		const headingTop = () =>
			page.evaluate((first) => {
				const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect()
					.top;
				const heading = [...document.querySelectorAll(".lf-section h2")].find((h) =>
					(h.textContent ?? "").startsWith(`w${first} `),
				);
				return heading ? heading.getBoundingClientRect().top - top : null;
			}, chapter.startWord);
		await rest(page);
		for (const at of [0, 1000, 2000, 3000]) {
			if (at > 0) await page.waitForTimeout(1000);
			const offset = await headingTop();
			expect(offset, `${at} ms: the heading is drawn`).not.toBeNull();
			expect(
				Math.abs(offset as number),
				`${at} ms: the heading item at the top ±2 px`,
			).toBeLessThanOrEqual(2);
		}
		expect(await oracleTopWord(page), "the first rendered word is the heading's").toBe(
			chapter.startWord,
		);
		expect(await saves(page), "the jump browses (LESE-232)").toEqual([]);
		await harness(page, (h) => h.controller.readFromHere());
		expect(await saves(page)).toEqual([{ word: chapter.startWord, source: "browse" }]);
	});

	test("I6d: under the 24 px browse strip a jump lands its heading or line just below it; Read from here saves the jump's word and a relayout then keeps the text still, Back shows the saved word at the very top", async ({
		page,
	}) => {
		await openPositionHarness(page, { sections: 60, words: WORDS, start: START, inset: 24 });
		const headingTop = (first: number) =>
			page.evaluate((w) => {
				const top = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect()
					.top;
				const heading = [...document.querySelectorAll(".lf-section h2")].find((h) =>
					(h.textContent ?? "").startsWith(`w${w} `),
				);
				return heading ? heading.getBoundingClientRect().top - top : null;
			}, first);
		const chapter = await page.evaluate(
			() => (window as unknown as JumpWindow).harness.chapters[40],
		);
		await goTo(page, chapter.startWord);
		await rest(page);
		for (const at of [0, 1000, 2000]) {
			if (at > 0) await page.waitForTimeout(1000);
			const top = await headingTop(chapter.startWord);
			expect(top, `${at} ms: the heading is drawn`).not.toBeNull();
			expect(
				Math.abs((top as number) - 24),
				`${at} ms: the heading just below the strip`,
			).toBeLessThanOrEqual(2);
		}
		expect(await saves(page), "the jump saves nothing").toEqual([]);
		await harness(page, (h) => h.controller.readFromHere());
		expect(await saves(page), "never a word under the strip").toEqual([
			{ word: chapter.startWord, source: "browse" },
		]);
		const afterRead = await headingTop(chapter.startWord);
		await harness(page, (h) => h.layout.relayout());
		await rest(page);
		expect(
			await headingTop(chapter.startWord),
			"a relayout after Read here keeps the text still",
		).toBe(afterRead);
		expect(await saves(page), "and saves nothing").toHaveLength(1);

		const target = Math.round(60 * WORDS * 0.61) + 9;
		await goTo(page, target);
		await rest(page);
		const wordTop = await page.evaluate((w) => {
			const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
			const walker = document.createTreeWalker(
				document.querySelector(".lf-reader") as Node,
				NodeFilter.SHOW_TEXT,
			);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				const match = token.exec(node.textContent ?? "");
				if (!match) continue;
				const range = document.createRange();
				range.setStart(node, match.index + match[1].length);
				range.setEnd(node, match.index + match[1].length + `w${w}`.length);
				const view = (document.querySelector(".lf-scroll") as HTMLElement).getBoundingClientRect();
				return range.getClientRects()[0].top - view.top;
			}
			return null;
		}, target);
		expect(
			Math.abs((wordTop as number) - 24),
			"the jump's line just below the strip",
		).toBeLessThanOrEqual(2);
		await harness(page, (h) => h.controller.back());
		await rest(page);
		expect(await oracleTopWord(page), "Back shows the saved word").toBe(chapter.startWord);
		expect(await saves(page)).toHaveLength(1);
	});

	test("J4: a scrub release mid-paragraph shows the word and saves nothing", async ({ page }) => {
		await open(page);
		const target = Math.round(60 * WORDS * 0.73) + 7;
		await goTo(page, target);
		await rest(page);
		expect(await isOnScreen(page, target), "the scrubbed word is on screen").toBe(true);
		expect(await saves(page)).toEqual([]);
		const anchor = await page.evaluate(
			() => (window as unknown as JumpWindow).harness.controller.browseAnchor()?.word,
		);
		expect(anchor, "the bar's anchor tick is the saved word").toBe(START);
		expect(await leaveAndReopen(page)).toBe(START);
	});

	test("J5: a contents jump in the page layout shows the chapter's page and saves nothing", async ({
		page,
	}) => {
		await open(page, START, "page");
		const target = sectionStart(40, WORDS);
		await goTo(page, target);
		await page.waitForTimeout(700);
		expect(await isOnScreen(page, target)).toBe(true);
		expect(await saves(page)).toEqual([]);
		expect(await leaveAndReopen(page, "page")).toBe(START);
		expect(await isOnScreen(page, START)).toBe(true);
	});

	test("J7: search hits are in the page's highlight registry and painted on screen", async ({
		page,
	}) => {
		await openPositionHarness(page, { sections: 60, words: WORDS, start: START, decorate: 0 });
		const target = START + 9000;
		await page.evaluate((w) => {
			const h = (window as unknown as JumpWindow).harness;
			const spans = h.search(`w${w} `)?.spans ?? [];
			h.decorations?.set("search", spans);
			h.api.goToWord(spans[0].start);
		}, target);
		await rest(page);
		const painted = await page.evaluate(() => {
			const ranges = [...(CSS.highlights.get("lf-search") ?? [])] as Range[];
			const box = ranges[0]?.getClientRects()[0];
			return {
				count: ranges.length,
				text: ranges[0]?.toString(),
				box: box && { x: box.x, y: box.y, width: box.width, height: box.height },
			};
		});
		expect(painted.count, "the hit's range is registered").toBeGreaterThan(0);
		expect(painted.text).toBe(`w${target}`);
		const box = painted.box;
		if (!box) throw new Error("the hit has no box");
		expect(box.y, "on screen").toBeGreaterThanOrEqual(-2);
		expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
		const shot = () => page.screenshot({ clip: box });
		const marked = await shot();
		await page.evaluate(() =>
			(window as unknown as JumpWindow).harness.decorations?.set("search", []),
		);
		expect(
			Buffer.compare(marked, await shot()),
			"the mark is painted, and goes with the search",
		).not.toBe(0);
		expect(await saves(page)).toEqual([]);
	});

	test("J6: a viewport change, as fullscreen makes, keeps the top word and saves nothing", async ({
		page,
	}) => {
		await open(page);
		await page.setViewportSize({ width: PHONE.width, height: PHONE.height + 120 });
		await rest(page);
		expect(await oracleTopWord(page)).toBe(START);
		await page.setViewportSize(PHONE);
		await rest(page);
		expect(await oracleTopWord(page)).toBe(START);
		await page.waitForTimeout(1200);
		expect(await saves(page)).toEqual([]);
	});
});
