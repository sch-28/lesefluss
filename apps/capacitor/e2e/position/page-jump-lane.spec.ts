import { expect, type Page } from "@playwright/test";
import { type FramedPage, test } from "../helpers/framed-page";
import { type HarnessWindow, openHarness, wordsOnPage } from "../helpers/layout-harness";
import {
	controllerWord,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	sectionStart,
	touch,
	touchDown,
	touchMove,
	touchUp,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * The page and jump lane of the position harness (LESE-103.7), at 1 fps
 * through CDP BeginFrameControl. A turn moves the strip by an animated
 * transform, so what a turn shows lands only with a presented frame; the
 * expected word is always read off the drawn page, never from the layout.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;

type PageHarness = HarnessWindow & {
	harness: {
		layout: { where(): { section: number; chunk: number; page: number; pages: number } };
		typography(change: Record<string, unknown>): void;
		api: { goToWord(word: number): void };
		controller: {
			navigate(word: number, source: string): void;
			back(): void;
			readFromHere(): void;
			browseAnchor(): { word: number } | null;
		};
	};
};

/** Resolves right after the next presented frame: at 1 fps, a second of input follows before another. */
const nextFrame = (page: Page) =>
	page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

async function framesDrawn(page: Page) {
	await nextFrame(page);
	await nextFrame(page);
}

/** The strip's presented translateX against the one the last turn asked for. */
const stripX = (page: Page) =>
	page.evaluate(() => {
		const strip = document.querySelector(".lf-pages-clip")?.firstElementChild as HTMLElement;
		const presented = new DOMMatrix(getComputedStyle(strip).transform).m41;
		const target = new DOMMatrix(strip.style.transform || "none").m41;
		return { presented, target };
	});

/** Draws frames until the strip's turn transition has presented its target. */
async function stripAtRest(page: Page) {
	await expect
		.poll(
			async () => {
				await nextFrame(page);
				const strip = await stripX(page);
				return strip.presented === strip.target;
			},
			{ timeout: 15_000 },
		)
		.toBe(true);
}

async function openPages(framedPage: (o?: { viewport?: typeof PHONE }) => Promise<FramedPage>) {
	const framed = await framedPage({ viewport: PHONE });
	const { page } = framed;
	await openHarness(page, { mode: "page", sections: 60, words: WORDS, start: START });
	await page.locator(".lf-pages").focus();
	await framesDrawn(page);
	expect(await wordsOnPage(page), "the harness opens on its start word's page").toContain(START);
	return framed;
}

/** The first word drawn one page to the right of the visible one, in the strip the next turn brings in. */
const firstWordOfNextPage = (page: Page) =>
	page.evaluate(() => {
		const clip = document.querySelector(".lf-pages-clip")?.getBoundingClientRect();
		const root = document.querySelector(".lf-reader");
		if (!clip || !root) return null;
		const left = clip.left + clip.width;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (const match of (node.textContent ?? "").matchAll(/w(\d+)/g)) {
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const rect = range.getClientRects()[0];
				if (!rect) continue;
				const mid = rect.left + rect.width / 2;
				const middle = rect.top + rect.height / 2;
				if (mid >= left && mid <= left + clip.width && middle >= clip.top && middle <= clip.bottom)
					return Number(match[1]);
			}
		}
		return null;
	});

/** The first word drawn on the page: the page layout's expected word. */
async function firstWordOnPage(page: Page) {
	const words = await wordsOnPage(page);
	expect(words.length, "the page shows words").toBeGreaterThan(0);
	return words[0];
}

test.describe("position harness, page lane", () => {
	test("I3d: 20 turns forward and back within 1 s at 1 fps land through frames and save the last page's first word @lowfps", async ({
		framedPage,
	}) => {
		test.setTimeout(180_000);
		const { page, setFrameMs } = await openPages(framedPage);
		const before = await wordsOnPage(page);
		const perPage = before.length;
		// Steps a reader can't read keep the run out of browse only while it stays under its distance.
		const route = [1, 1, 1, 1, 1, -1, -1, -1, 1, 1, 1, 1, -1, -1, 1, 1, -1, 1, 1, 1] as const;
		let at = 0;
		let farthest = 0;
		for (const step of route) {
			at += step;
			farthest = Math.max(farthest, Math.abs(at));
		}
		const where = await page.evaluate(() =>
			(window as unknown as PageHarness).harness.layout.where(),
		);
		expect(where.page + farthest, "every turn stays inside the chunk").toBeLessThan(where.pages);
		expect(farthest * perPage, "the run stays under the browse distance").toBeLessThan(2000);

		await page.evaluate(() => {
			const w = window as unknown as {
				__frames: number;
				__turns: { t: number; frame: number; presented: number; target: number }[];
			};
			w.__frames = 0;
			w.__turns = [];
			const tick = () => {
				w.__frames++;
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
			const strip = document.querySelector(".lf-pages-clip")?.firstElementChild as HTMLElement;
			// Bubbling to the window runs after the layout's own keydown handler made the turn.
			window.addEventListener("keydown", (event) => {
				w.__turns.push({
					t: event.timeStamp,
					frame: w.__frames,
					presented: new DOMMatrix(getComputedStyle(strip).transform).m41,
					target: new DOMMatrix(strip.style.transform || "none").m41,
				});
			});
		});
		setFrameMs(1000);
		await readingPace(page);
		await nextFrame(page);
		const savedBefore = (await saves(page)).length;
		const startX = (await stripX(page)).target;
		// One page on is the clip's width plus the gap the next page starts after (LESE-372).
		const stride = await page.evaluate(() => {
			const clip = document.querySelector(".lf-pages-clip");
			const chunk = clip?.querySelector<HTMLElement>('[style*="column-gap"]');
			const gap = chunk ? Number.parseFloat(getComputedStyle(chunk).columnGap) || 0 : 0;
			return (clip?.getBoundingClientRect().width ?? 0) + gap;
		});
		expect(stride, "the page pitch includes a page gap").toBeGreaterThan(
			await page.evaluate(
				() => document.querySelector(".lf-pages-clip")?.getBoundingClientRect().width ?? 0,
			),
		);
		for (const step of route) await page.keyboard.press(step > 0 ? "ArrowRight" : "ArrowLeft");

		const turns = await page.evaluate(
			() =>
				(
					window as unknown as {
						__turns: { t: number; frame: number; presented: number; target: number }[];
					}
				).__turns,
		);
		expect(turns, "every key was a turn").toHaveLength(route.length);
		const span = (turns.at(-1)?.t ?? 0) - turns[0].t;
		test
			.info()
			.annotations.push({ type: "measured", description: `20 turns in ${span.toFixed(0)} ms` });
		expect(span, "the 20 inputs fell within 1 s").toBeLessThan(1000);
		const frames = new Set(turns.map((t) => t.frame));
		expect(frames.size, "the burst spans at most two presented frames").toBeLessThanOrEqual(2);
		for (const turn of turns) {
			const first = turns.find((t) => t.frame === turn.frame);
			expect(turn.presented, "between two frames the presented strip never moves").toBe(
				first?.presented,
			);
		}
		const unpresented = turns.filter((t) => t.presented !== t.target).length;
		expect(
			unpresented,
			"a turn's page is not on screen until a frame presents it",
		).toBeGreaterThanOrEqual(route.length - frames.size);

		await framesDrawn(page);
		const strip = await stripX(page);
		expect(strip.presented, "the frames present the last turn's page").toBe(strip.target);
		expect(
			strip.target,
			"no turn was dropped or merged: the strip ends where the route leads",
		).toBeCloseTo(startX - at * stride, 0);
		const shown = await firstWordOnPage(page);
		const log = await saves(page);
		expect(log.length, "every turn saved").toBeGreaterThan(savedBefore);
		expect(log.at(-1), "the last save is the first word of the page the last turn shows").toEqual({
			word: shown,
			source: "settle",
		});
		expect(await controllerWord(page)).toBe(shown);
		expect(shown, "the route ends pages on").toBeGreaterThan(before.at(-1) ?? START);
	});

	const CHANGES: [string, (page: Page) => Promise<void>][] = [
		[
			"a larger font size",
			(page) =>
				page.evaluate(() =>
					(window as unknown as PageHarness).harness.typography({ fontSizePx: 26 }),
				),
		],
		[
			"a smaller font size",
			(page) =>
				page.evaluate(() =>
					(window as unknown as PageHarness).harness.typography({ fontSizePx: 15 }),
				),
		],
		["a smaller window", (page) => page.setViewportSize({ width: 340, height: 640 })],
		["rotation to landscape", (page) => page.setViewportSize({ width: 800, height: 390 })],
		["rotation back to portrait", (page) => page.setViewportSize(PHONE)],
	];

	test("N1, N3: font size, window size and rotation mid-section and mid-turn at 1 fps never move the saved word @lowfps", async ({
		framedPage,
	}) => {
		test.setTimeout(300_000);
		const { page, setFrameMs } = await openPages(framedPage);
		await readingPace(page);
		await page.keyboard.press("ArrowRight");
		await stripAtRest(page);
		setFrameMs(1000);

		for (const [label, change] of CHANGES) {
			await stripAtRest(page);
			await readingPace(page);
			const count = (await saves(page)).length;
			const expected = await firstWordOfNextPage(page);
			expect(expected, `${label}: the next page is drawn in the strip`).not.toBeNull();
			await nextFrame(page);
			await page.keyboard.press("ArrowRight");
			const midTurn = await stripX(page);
			expect(midTurn.presented, `${label}: the turn is not presented yet`).not.toBe(midTurn.target);
			await change(page);
			await framesDrawn(page);
			await framesDrawn(page);

			const log = await saves(page);
			expect(log.slice(count), `${label}: the turn saved its page's first word, once`).toEqual([
				{ word: expected, source: "settle" },
			]);
			expect(await wordsOnPage(page), `${label}: the relaid page shows the saved word`).toContain(
				expected,
			);
			expect(await controllerWord(page), `${label}: the controller keeps it`).toBe(expected);

			await change(page);
			await framesDrawn(page);
			expect(
				await wordsOnPage(page),
				`${label} again at rest: the word stays on the page`,
			).toContain(expected);
			expect((await saves(page)).length, `${label} at rest: a relayout saves nothing`).toBe(
				count + 1,
			);
		}
	});

	const harnessCall = (page: Page, call: string, word?: number) =>
		page.evaluate(
			([name, w]) => {
				const { harness } = window as unknown as PageHarness;
				if (name === "jump") harness.api.goToWord(w as number);
				else if (name === "navigate") harness.controller.navigate(w as number, "jump");
				else if (name === "back") harness.controller.back();
				else harness.controller.readFromHere();
			},
			[call, word] as const,
		);

	async function turn(page: Page, key: string) {
		await readingPace(page);
		await page.keyboard.press(key);
		await stripAtRest(page);
		await framesDrawn(page);
	}

	test("L1, C6: opening at word 0 on the chapter heading, or an empty or heading-only book, saves nothing and throws nothing", async ({
		framedPage,
	}) => {
		const { page } = await framedPage({ viewport: PHONE });
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await openHarness(page, { mode: "page", sections: 60, words: WORDS, start: 0 });
		await framesDrawn(page);
		await page.waitForTimeout(1000);
		expect(await firstWordOnPage(page)).toBe(0);
		expect(await saves(page), "word 0 saves nothing").toEqual([]);

		for (const sections of [0, 1]) {
			await openHarness(page, { mode: "page", sections, words: 0, start: 0 });
			await page.locator(".lf-pages").focus();
			await readingPace(page);
			await page.keyboard.press("ArrowRight");
			await framesDrawn(page);
			await page.waitForTimeout(1000);
			expect(await saves(page), `${sections} sections: nothing is saved`).toEqual([]);
		}
		expect(errors).toEqual([]);
	});

	test("L1c: opening at word 0 of a book with a cover a page tall shows the cover, saves nothing, and the next page starts at word 0 (LESE-239)", async ({
		framedPage,
	}) => {
		const { page } = await framedPage({ viewport: PHONE });
		await openHarness(page, { mode: "page", sections: 4, words: WORDS, start: 0, cover: 2000 });
		const coverShown = () =>
			page.evaluate(() => {
				const clip = document.querySelector(".lf-pages-clip")?.getBoundingClientRect();
				const cover = document.querySelector(".lf-image")?.getBoundingClientRect();
				return !!clip && !!cover && cover.left >= clip.left && cover.right <= clip.right;
			});
		const relayout = async (fontSizePx: number) => {
			await page.evaluate(
				(px) => (window as unknown as PageHarness).harness.typography({ fontSizePx: px }),
				fontSizePx,
			);
			await stripAtRest(page);
			await framesDrawn(page);
		};
		await expect.poll(coverShown, { message: "the cover is on the shown page" }).toBe(true);
		expect(await wordsOnPage(page), "no text shares the cover's page").toEqual([]);
		expect(await saves(page), "the open saves nothing").toEqual([]);

		await relayout(22);
		expect(await coverShown(), "a relayout keeps the cover").toBe(true);

		await page.locator(".lf-pages").focus();
		await turn(page, "ArrowRight");
		expect(await firstWordOnPage(page)).toBe(0);
		await relayout(18);
		expect(await firstWordOnPage(page), "a relayout keeps the first text page").toBe(0);
		expect(await coverShown(), "and does not snap back to the cover").toBe(false);
		expect(await saves(page), "nothing saved").toEqual([]);
	});

	test("L2p: a turned-to page reopened ×5 shows the saved word first and saves nothing", async ({
		framedPage,
	}) => {
		const { page } = await openPages(framedPage);
		await turn(page, "ArrowRight");
		const saved = await firstWordOnPage(page);
		expect(await saves(page)).toEqual([{ word: saved, source: "settle" }]);
		for (let i = 0; i < 5; i++) {
			await openHarness(page, { mode: "page", sections: 60, words: WORDS, start: saved });
			await framesDrawn(page);
			await page.waitForTimeout(500);
			await framesDrawn(page);
			expect(await firstWordOnPage(page), `reopen ${i + 1}: the saved word starts the page`).toBe(
				saved,
			);
			expect(await saves(page), `reopen ${i + 1} saves nothing`).toEqual([]);
			expect(await controllerWord(page)).toBe(saved);
		}
	});

	test("I3d: arrow, page and space keys each save the new page's first word, once per turn", async ({
		framedPage,
	}) => {
		const { page } = await openPages(framedPage);
		for (const key of ["ArrowRight", "PageDown", " ", "ArrowLeft", "PageUp"]) {
			const count = (await saves(page)).length;
			const from = await firstWordOnPage(page);
			await turn(page, key);
			const shown = await firstWordOnPage(page);
			expect(shown, `${key} turned the page`).not.toBe(from);
			expect((await saves(page)).slice(count), `${key}: one save`).toEqual([
				{ word: shown, source: "settle" },
			]);
			expect(await controllerWord(page)).toBe(shown);
		}
	});

	test("I3e: a swipe left and right each save the new page's first word, once per turn; a vertical drag saves nothing", async ({
		framedPage,
	}) => {
		const { page } = await framedPage({ viewport: PHONE });
		await openHarness(page, { mode: "page", sections: 60, words: WORDS, start: START, input: 1 });
		await framesDrawn(page);
		const box = await page.locator(".lf-pages").boundingBox();
		if (!box) throw new Error("no page view");
		const y = box.y + box.height / 2;
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
		const drag = async (fromX: number, dx: number, dy = 0) => {
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: fromX, y }],
			});
			for (let step = 1; step <= 5; step++)
				await cdp.send("Input.dispatchTouchEvent", {
					type: "touchMove",
					touchPoints: [{ x: fromX + (dx * step) / 5, y: y + (dy * step) / 5 }],
				});
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await stripAtRest(page);
			await framesDrawn(page);
		};
		const left = box.x + box.width * 0.7;
		for (const dx of [-120, -120, 120]) {
			await readingPace(page);
			const count = (await saves(page)).length;
			const from = await firstWordOnPage(page);
			await drag(dx < 0 ? left : box.x + box.width * 0.3, dx);
			const shown = await firstWordOnPage(page);
			expect(shown, `a ${dx}px swipe turned the page`).not.toBe(from);
			expect((await saves(page)).slice(count), `${dx}px: one save`).toEqual([
				{ word: shown, source: "settle" },
			]);
			expect(await controllerWord(page)).toBe(shown);
		}
		const count = (await saves(page)).length;
		const from = await firstWordOnPage(page);
		await drag(left, -30, 160);
		expect(await firstWordOnPage(page), "a vertical drag turns nothing").toBe(from);
		expect((await saves(page)).slice(count), "a vertical drag saves nothing").toEqual([]);
		expect(await page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true);
		await cdp.detach();
	});

	test("I12: in page mode a jump browses without a save, back returns to the anchor's page, and reading from a jump saves its target", async ({
		framedPage,
	}) => {
		const { page } = await openPages(framedPage);
		const target = sectionStart(40, WORDS) + 2;
		await harnessCall(page, "jump", target);
		await framesDrawn(page);
		expect(await wordsOnPage(page), "the jump shows its target").toContain(target);
		expect(await saves(page), "a jump saves nothing").toEqual([]);
		expect(await controllerWord(page)).toBe(START);

		await harnessCall(page, "back");
		await framesDrawn(page);
		expect(await wordsOnPage(page), "back shows the anchor's page").toContain(START);
		expect(await saves(page), "back saves nothing").toEqual([]);

		await harnessCall(page, "jump", target);
		await framesDrawn(page);
		await harnessCall(page, "read");
		expect(await saves(page), "reading from the jump saves the target").toEqual([
			{ word: target, source: "browse" },
		]);
		expect(await controllerWord(page)).toBe(target);
	});

	test("I17: in page mode a jump, then quick turns follow at once, save nothing, and Back returns to the pre-jump page", async ({
		framedPage,
	}) => {
		const { page } = await openPages(framedPage);
		const target = sectionStart(40, WORDS) + 2;
		await harnessCall(page, "jump", target);
		await framesDrawn(page);
		for (let i = 0; i < 3; i++) {
			const from = await firstWordOnPage(page);
			await page.keyboard.press("ArrowRight");
			await stripAtRest(page);
			await framesDrawn(page);
			expect(await firstWordOnPage(page), "each turn shows the next page").toBeGreaterThan(from);
		}
		expect(await saves(page), "turns after a jump save nothing").toEqual([]);
		expect(await controllerWord(page), "the saved word is the pre-jump one").toBe(START);

		await harnessCall(page, "back");
		await framesDrawn(page);
		expect(await wordsOnPage(page), "back shows the pre-jump page").toContain(START);
		expect(await saves(page), "back saves nothing").toEqual([]);
	});

	test("I17: in page mode a jump, then turns at reading pace adopt the page read to", async ({
		framedPage,
	}) => {
		const { page } = await openPages(framedPage);
		await harnessCall(page, "jump", sectionStart(40, WORDS) + 2);
		await framesDrawn(page);
		for (let i = 0; i < 4; i++) await turn(page, "ArrowRight");
		const shown = await firstWordOnPage(page);
		expect((await saves(page)).at(-1), "reading on saves the page read to").toEqual({
			word: shown,
			source: "browse",
		});
		expect(await controllerWord(page)).toBe(shown);
	});

	test("I3c: in page mode a turn right after a Go there landing saves the turned-to page after the target", async ({
		framedPage,
	}) => {
		const { page } = await openPages(framedPage);
		const target = sectionStart(40, WORDS) + 2;
		await readingPace(page);
		await harnessCall(page, "navigate", target);
		await framesDrawn(page);
		expect(await wordsOnPage(page)).toContain(target);
		await page.keyboard.press("ArrowRight");
		await stripAtRest(page);
		await framesDrawn(page);
		const shown = await firstWordOnPage(page);
		expect(shown, "the turn moved on from the target").toBeGreaterThan(target);
		expect(await saves(page), "the target, then the turned-to page").toEqual([
			{ word: target, source: "jump" },
			{ word: shown, source: "settle" },
		]);
		expect(await controllerWord(page)).toBe(shown);
	});
});

test.describe("position harness, jump lane", () => {
	// The scroll layout's sections stay as small as the scroll lane's: at 1 fps a long one stalls frames.
	const SCROLL_WORDS = 600;
	const SCROLL_START = sectionStart(20, SCROLL_WORDS) + 2;
	const TARGET = sectionStart(40, SCROLL_WORDS) + 300;

	async function openScroll(framedPage: (o?: { viewport?: typeof PHONE }) => Promise<FramedPage>) {
		const framed = await framedPage({ viewport: PHONE });
		await openPositionHarness(framed.page, {
			sections: 60,
			words: SCROLL_WORDS,
			start: SCROLL_START,
		});
		expect(await oracleTopWord(framed.page)).toBe(SCROLL_START);
		await framed.page.mouse.move(195, 400);
		framed.setFrameMs(1000);
		await readingPace(framed.page);
		return framed;
	}

	const INPUTS: [string, (page: Page) => Promise<void>][] = [
		["a wheel", (page) => page.mouse.wheel(0, 900)],
		[
			"a touch drag",
			async (page) => {
				const cdp = await touch(page);
				await touchDown(cdp, 650);
				await touchMove(cdp, 650, 250, 8);
				await touchUp(cdp);
			},
		],
		[
			"a key",
			async (page) => {
				await page.locator(".lf-scroll").focus();
				await page.keyboard.press("PageDown");
			},
		],
	];

	for (const [label, input] of INPUTS) {
		test(`I3c: during a jump's landing at 1 fps, ${label} wins: the view rests past the target and only reading from there saves it @lowfps`, async ({
			framedPage,
		}) => {
			test.setTimeout(240_000);
			const { page } = await openScroll(framedPage);
			const count = (await saves(page)).length;
			await nextFrame(page);
			await page.evaluate(
				(w) => (window as unknown as PageHarness).harness.api.goToWord(w),
				TARGET,
			);
			await input(page);
			await rest(page, 2500);

			const atRest = await oracleTopWord(page);
			expect(atRest, "the input moved the view on from the jump target").toBeGreaterThan(TARGET);
			expect(
				await page.evaluate(
					() => (window as unknown as PageHarness).harness.controller.kept().word,
				),
				"the controller keeps the word the input left on top",
			).toBe(atRest);
			expect((await saves(page)).slice(count), "a jump preview saves nothing").toEqual([]);

			await page.waitForTimeout(2000);
			await rest(page, 1500);
			expect(await oracleTopWord(page), "nothing pulls the view back to the target").toBe(atRest);

			await page.evaluate(() =>
				(window as unknown as PageHarness).harness.controller.readFromHere(),
			);
			expect((await saves(page)).slice(count), "reading from here saves the word at rest").toEqual([
				{ word: atRest, source: "browse" },
			]);
		});
	}

	test("I3c: a wheel during a Go there landing at 1 fps wins: after the target, the word at rest is saved @lowfps", async ({
		framedPage,
	}) => {
		test.setTimeout(240_000);
		const { page } = await openScroll(framedPage);
		const count = (await saves(page)).length;
		await nextFrame(page);
		await page.evaluate(
			(w) => (window as unknown as PageHarness).harness.controller.navigate(w, "jump"),
			TARGET,
		);
		await page.mouse.wheel(0, 900);
		await rest(page, 2500);

		const atRest = await oracleTopWord(page);
		expect(atRest, "the wheel moved the view on from the target").toBeGreaterThan(TARGET);
		expect(
			(await saves(page)).slice(count),
			"the target, then the word the wheel rests on",
		).toEqual([
			{ word: TARGET, source: "jump" },
			{ word: atRest, source: "settle" },
		]);
		expect(await controllerWord(page)).toBe(atRest);
	});

	test("N3b: a resize across the Auto threshold (3 → 2 → 3 columns) and back keeps the word on the page and saves nothing", async ({
		framedPage,
	}) => {
		const WIDE = { width: 1920, height: 1080 };
		const { page } = await framedPage({ viewport: WIDE });
		await openHarness(page, { mode: "page", sections: 60, words: WORDS, start: START });
		await page.locator(".lf-pages").focus();
		await framesDrawn(page);
		const columns = () =>
			page.evaluate(() => {
				const chunk = document.querySelector<HTMLElement>(".lf-chunk");
				return Number(chunk?.style.columnCount || 1);
			});
		const geometry = () =>
			page.evaluate(() => (window as unknown as PageHarness).harness.layout.where());
		expect(await columns(), "Auto shows three columns at 1920 px").toBe(3);
		await readingPace(page);
		await page.keyboard.press("ArrowRight");
		await stripAtRest(page);
		await framesDrawn(page);
		const kept = await firstWordOnPage(page);
		const count = (await saves(page)).length;
		const atWide = await geometry();

		await page.setViewportSize({ width: 1280, height: 1080 });
		await framesDrawn(page);
		expect(await columns(), "two columns at 1280 px").toBe(2);
		expect(await wordsOnPage(page), "1280 px: the kept word stays on the page").toContain(kept);

		await page.setViewportSize(WIDE);
		await framesDrawn(page);
		expect(await columns(), "three columns again").toBe(3);
		expect(await wordsOnPage(page), "back at 1920 px: the kept word stays on the page").toContain(
			kept,
		);
		expect(await geometry(), "the same page of the same chunk, no phantom page").toEqual(atWide);
		expect((await saves(page)).length, "a resize saves nothing").toBe(count);
		expect(await controllerWord(page)).toBe(kept);
	});
});
