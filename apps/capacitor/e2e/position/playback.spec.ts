import { expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type HarnessWindow, openHarness } from "../helpers/layout-harness";
import {
	browseAnchor,
	controllerWord,
	fling,
	openPositionHarness,
	PHONE,
	readingPace,
	rest,
	saves,
	scrollTop,
	sectionStart,
	touch,
} from "./fixtures";
import { oracleTopWord } from "./oracle";

/**
 * RSVP and read aloud on the position harness (LESE-92.7), through the bridges
 * the shell drives them with. The views themselves (RsvpView, the TTS engine)
 * are the legacy ones and stay out: a spec reports words as they would.
 */
const WORDS = 3000;
const START = sectionStart(20, WORDS) + 2;

type Playback = {
	rsvp: { enter(): void; report(word: number, isPlaying: boolean): void; exit(): void };
	voice: {
		starting(): void;
		spoken(word: number): void;
		status(next: "off" | "playing" | "paused", spoken: number | null): number | null;
		stop(): void;
	};
};
type PlaybackWindow = HarnessWindow & {
	harness: {
		playback: Playback;
		controller: { flush(): Promise<boolean>; back(): void };
		paired: { device(word: number, rev: number): void };
	};
};

const open = (page: Page) =>
	openPositionHarness(page, { sections: 60, words: WORDS, start: START });

/** The page layout has no lazy sections to wait for: the slide's end and two frames. */
async function openPages(page: Page) {
	await openHarness(page, { sections: 60, words: WORDS, start: START, mode: "page" });
}
async function slid(page: Page) {
	await page.waitForTimeout(700);
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
	);
}

const rsvp = (page: Page, run: string, ...args: (number | boolean)[]) =>
	page.evaluate(
		([name, values]) => {
			const bridge = (window as unknown as PlaybackWindow).harness.playback.rsvp;
			(bridge[name as keyof typeof bridge] as (...a: unknown[]) => void)(...values);
		},
		[run, args] as const,
	);

const voice = (page: Page, run: string, ...args: (number | string | null)[]) =>
	page.evaluate(
		([name, values]) => {
			const bridge = (window as unknown as PlaybackWindow).harness.playback.voice;
			return (bridge[name as keyof typeof bridge] as (...a: unknown[]) => unknown)(...values);
		},
		[run, args] as const,
	);

/** The word's first box, by text search, against the window. */
const wordBox = (page: Page, word: number) =>
	page.evaluate((w) => {
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		const token = new RegExp(`(^|\\s)w${w}(?=\\s|$)`);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const match = token.exec(node.textContent ?? "");
			if (!match) continue;
			const range = document.createRange();
			const at = match.index + match[1].length;
			range.setStart(node, at);
			range.setEnd(node, at + `w${w}`.length);
			const { top, left, right, bottom } = range.getClientRects()[0];
			const viewport = document.querySelector(".lf-scroll, .lf-pages") as HTMLElement;
			return { top, left, right, bottom, viewportTop: viewport.getBoundingClientRect().top };
		}
		return null;
	}, word);

const isOnScreen = async (page: Page, word: number) => {
	const box = await wordBox(page, word);
	return (
		!!box && box.left >= 0 && box.right <= PHONE.width && box.top >= 0 && box.bottom <= PHONE.height
	);
};

/** The word's line sits at the top of the scroll viewport, where a follow or a seek puts it. */
async function expectLineAtTop(page: Page, word: number, label: string) {
	const box = await wordBox(page, word);
	expect(box, `${label}: the word is rendered`).not.toBeNull();
	expect(
		Math.abs((box?.top ?? 0) - (box?.viewportTop ?? 0)),
		`${label}: its line is at the top`,
	).toBeLessThan(6);
}

test.describe("playback on the new reader", () => {
	test.use({ viewport: PHONE, hasTouch: true });

	test("P1: RSVP back to the scroll layout shows and keeps RSVP's word", async ({ page }) => {
		await open(page);
		await rsvp(page, "enter");
		await rsvp(page, "report", START + 300, false);
		await rsvp(page, "report", START + 340, true);
		await rsvp(page, "exit");
		// RsvpView's unmount report after the switch: its old word changes nothing.
		await rsvp(page, "report", START + 10, false);
		await rest(page);
		expect(await controllerWord(page)).toBe(START + 340);
		expect((await saves(page)).map((s) => s.word)).toEqual([START + 300, START + 340]);
		await expectLineAtTop(page, START + 340, "after RSVP");
		const top = await oracleTopWord(page);
		await page.waitForTimeout(1200);
		await rest(page);
		expect(await oracleTopWord(page), "the word on screen stays").toBe(top);
		expect((await saves(page)).length, "nothing more is saved").toBe(2);
	});

	test("P2: RSVP back to the page layout shows the page holding RSVP's word", async ({ page }) => {
		await openPages(page);
		await rsvp(page, "enter");
		await rsvp(page, "report", START + 900, true);
		await rsvp(page, "report", START + 950, true);
		await rsvp(page, "exit");
		await slid(page);
		expect(await controllerWord(page)).toBe(START + 950);
		expect((await saves(page)).at(-1)?.word).toBe(START + 950);
		expect(await isOnScreen(page, START + 950), "RSVP's word is on the page shown").toBe(true);
		expect(await isOnScreen(page, START), "the page left behind is gone").toBe(false);
	});

	test("P3: the voice is followed on screen; a user fling detaches it and never moves the position", async ({
		page,
	}) => {
		await open(page);
		const cdp = await touch(page);
		await voice(page, "starting");
		await voice(page, "status", "playing", null);
		for (let word = START; word <= START + 60; word += 20) {
			await voice(page, "spoken", word);
			await rest(page, 100);
			await expectLineAtTop(page, word, `following w${word}`);
		}
		await readingPace(page);
		await fling(cdp, 500, { steps: 12 });
		await rest(page);
		const landed = await scrollTop(page);
		for (let word = START + 61; word <= START + 70; word++) await voice(page, "spoken", word);
		await rest(page);
		expect(
			await scrollTop(page),
			"the next spoken words leave the view where the user put it",
		).toBe(landed);
		expect(await browseAnchor(page), "browse is anchored at the spoken word").toBe(START + 70);
		expect(await controllerWord(page)).toBe(START + 70);
		await page.evaluate(() => (window as unknown as PlaybackWindow).harness.controller.flush());
		const log = await saves(page);
		expect(new Set(log.map((s) => s.source)), "only the voice saved").toEqual(
			new Set(["read-aloud"]),
		);
		expect(log.at(-1)?.word).toBe(START + 70);
	});

	test("P4: a page turn while listening is not undone by the next spoken word", async ({
		page,
	}) => {
		await openPages(page);
		await voice(page, "starting");
		await voice(page, "status", "playing", null);
		await voice(page, "spoken", START);
		await slid(page);
		expect(await isOnScreen(page, START)).toBe(true);
		await page.mouse.click(PHONE.width * 0.9, PHONE.height / 2);
		// Mid-slide: the turn has been decided, the animation still runs.
		await voice(page, "spoken", START + 1);
		await slid(page);
		await voice(page, "spoken", START + 2);
		await slid(page);
		expect(await isOnScreen(page, START + 2), "the turned page stays").toBe(false);
		expect(await browseAnchor(page)).toBe(START + 2);
	});

	test("P5: leaving while RSVP plays or the voice speaks saves the latest word", async ({
		page,
	}) => {
		await open(page);
		await rsvp(page, "enter");
		for (let word = START; word <= START + 30; word += 10) await rsvp(page, "report", word, true);
		await page.evaluate(() => (window as unknown as PlaybackWindow).harness.controller.flush());
		expect((await saves(page)).at(-1)?.word, "RSVP's latest word").toBe(START + 30);
		await rsvp(page, "exit");

		await voice(page, "starting");
		await voice(page, "status", "playing", null);
		for (let word = START + 40; word <= START + 80; word += 10) await voice(page, "spoken", word);
		await page.evaluate(() => (window as unknown as PlaybackWindow).harness.controller.flush());
		expect((await saves(page)).at(-1)?.word, "the voice's latest word").toBe(START + 80);
	});

	test("I16: an RSVP stop with a paired device further ahead stays on RSVP's word and offers Go there, a jump with Back", async ({
		page,
	}) => {
		await openPositionHarness(page, { sections: 60, words: WORDS, start: START, follow: 1 });
		await rsvp(page, "enter");
		await rsvp(page, "report", START + 300, false);
		await page.evaluate(
			(word) => (window as unknown as PlaybackWindow).harness.paired.device(word, 6_000),
			START + 900,
		);
		await rsvp(page, "report", START + 340, true);
		await rsvp(page, "exit");
		await rest(page);
		expect(await controllerWord(page), "the reader stays on RSVP's word").toBe(START + 340);
		expect((await saves(page)).at(-1)?.word, "RSVP's word is the saved one").toBe(START + 340);
		await expectLineAtTop(page, START + 340, "after RSVP");

		const saved = (await saves(page)).length;
		await page.getByRole("button", { name: "Go there" }).click();
		await rest(page);
		expect(await browseAnchor(page), "Back returns to RSVP's word").toBe(START + 340);
		expect(await isOnScreen(page, START + 900), "the device's word is shown").toBe(true);
		expect((await saves(page)).length, "the jump saves nothing").toBe(saved);
		await page.evaluate(() => (window as unknown as PlaybackWindow).harness.controller.back());
		await rest(page);
		expect(await controllerWord(page)).toBe(START + 340);
		await expectLineAtTop(page, START + 340, "after Back");
		expect((await saves(page)).length, "Back saves nothing").toBe(saved);
	});
});
