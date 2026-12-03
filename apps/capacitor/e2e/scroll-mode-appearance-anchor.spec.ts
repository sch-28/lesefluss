import type { EpubFixture } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { BROWSE_STRIP_PX } from "../src/reader/shell/browse-strip-inset";
import { BIG_BOOK_TITLE, seedBigBook } from "./helpers/big-book";
import { applyRemoteSettings } from "./helpers/remote-settings";
import { openBookFromLibrary, seedFixture, seedStrayAnchorBook } from "./helpers/seed";
import { reader, stepperDecrease, stepperIncrease } from "./page-objects/reader";

/**
 * Layout settings reflow the scroll reader's paragraphs, and the virtual list
 * shifts the scroll offset while it re-measures them. The reader has to keep
 * the line holding its word at the top and save nothing, whether the change is
 * made here or pulled in by sync. A reflow usually moves the word off the start
 * of its line, so the line, not the word itself, is what stays on top.
 *
 * Two widths: a phone, where narrow lines wrap a lot, and a desktop window,
 * where the column hits its max width and a half-cut top line went unnoticed.
 */
const PHONE = { width: 420, height: 900 };
const WIDE = { width: 1100, height: 1000 };

type Change = {
	name: string;
	viewport: { width: number; height: number };
	apply: (page: Page) => Promise<void>;
};

async function clickInAppearance(page: Page, click: (page: Page) => Promise<void>) {
	await reader.openAppearance(page);
	await click(page);
	await page.keyboard.press("Escape");
	await expect(page.locator(".appearance-popover-content")).toHaveCount(0);
}

/** One change per reflow path; the spacing and font settings left out share these paths. */
const CHANGES: Change[] = [
	{
		// The desktop column hits its max width, where a half-cut top line went unnoticed.
		name: "font size",
		viewport: WIDE,
		apply: async (page) => {
			await reader.increaseFontSize(page);
			await reader.increaseFontSize(page);
		},
	},
	{
		name: "the airy spacing preset",
		viewport: PHONE,
		apply: (page) =>
			clickInAppearance(page, (p) => p.getByRole("radio", { name: "Airy", exact: true }).click()),
	},
	{
		name: "justify pulled in by sync",
		viewport: WIDE,
		apply: (page) => applyRemoteSettings(page, { readerTextAlign: "justify" }),
	},
	{
		name: "letter, word and paragraph spacing pulled in by sync",
		viewport: PHONE,
		apply: (page) =>
			applyRemoteSettings(page, {
				readerLetterSpacing: 0.1,
				readerWordSpacing: 0.3,
				readerParagraphSpacing: 2,
			}),
	},
];

/** The computed style of a rendered word, to prove a change really reached the text. */
async function wordStyle(page: Page): Promise<string> {
	return page.evaluate(() => {
		const para = document.querySelector("[data-testid=reader-text] .lf-section p");
		if (!para) return "";
		const style = getComputedStyle(para);
		return `${style.fontSize}|${style.fontFamily}`;
	});
}

async function openMidChapter(page: Page, viewport: { width: number; height: number }) {
	await page.setViewportSize(viewport);
	await seedBigBook(page);
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);

	const savePending = reader.waitForNextSave(page);
	await reader.wheel(page, 2500);
	await savePending;
	const word = await reader.scrollModeTopWord(page);
	expect(await reader.lastSavedWord(page)).toBe(word);
	return word;
}

/** How `word` and its paragraph are laid out; changes whenever the text rewraps or its alignment changes. */
async function layoutOf(page: Page, word: number): Promise<string> {
	await reader.boxOfWord(page, word);
	return page.evaluate((word) => {
		const r = window.__e2eWords?.box(word);
		if (!r) return "unmounted";
		const words = window.__e2eWords;
		const block = [
			...document.querySelectorAll<HTMLElement>("[data-testid=reader-text] .lf-section p"),
		].find(
			(p) =>
				(words?.firstIn(p) ?? Number.POSITIVE_INFINITY) <= word && (words?.lastIn(p) ?? -1) >= word,
		);
		// Alignment too: justify leaves a paragraph's last line as it was.
		const style = block && getComputedStyle(block);
		const gap = style ? `${style.marginBottom}|${style.textAlign}` : "";
		// Word spacing can leave every line break in place; the next word still moves.
		const next = window.__e2eWords?.box(word + 1);
		return `${Math.round(r.x)}|${Math.round(r.height)}|${block?.offsetHeight ?? 0}|${gap}|${Math.round(next?.x ?? 0)}`;
	}, word);
}

/**
 * At the top edge, never above it: the settle rule would skip a line the edge
 * cuts. A few pixels below is the scroll offset rounding to whole pixels.
 */
const onTopEdge = (offset: number) => (offset >= 0 && offset < 4 ? "on top" : offset);

/** Where the line holding a word sits before a relayout, and how tall it is. */
type KeptLine = { offset: number; height: number };

async function keptLineOf(page: Page, word: number): Promise<KeptLine> {
	const box = await reader.boxOfWord(page, word);
	return { offset: await reader.wordLineOffsetFromTop(page, word), height: box?.height ?? 0 };
}

/**
 * Within a pixel of where the line sat before the change, which was itself at the top: at most
 * half the line above the top edge, as the settle rule takes it, or just below the browse strip.
 */
const onKeptOffset = ({ offset: kept, height }: KeptLine) => {
	expect(kept, "the kept line starts at the top").toBeGreaterThanOrEqual(-height / 2);
	expect(kept, "the kept line starts at the top").toBeLessThan(BROWSE_STRIP_PX + 4);
	return (offset: number) => (Math.abs(offset - kept) <= 1 ? "on top" : offset);
};

/** Lands there, and is still there once anything left to re-measure has had time to move it. */
async function expectOnTop(read: () => Promise<number>, onLine = onTopEdge) {
	await expect.poll(async () => onLine(await read()), { timeout: 10_000 }).toBe("on top");
	await new Promise((resolve) => setTimeout(resolve, 1000));
	expect(onLine(await read())).toBe("on top");
}

/** `kept`: the line's offset before a relayout, which it must keep; without it, the top edge. */
const expectLineOnTop = (page: Page, word: number, kept?: KeptLine) =>
	expectOnTop(
		() => reader.wordLineOffsetFromTop(page, word),
		kept === undefined ? onTopEdge : onKeptOffset(kept),
	);

/**
 * Checks the saved word before the count, so a failure shows which word was
 * saved. `saves` is a save-request count: a write decided now but committed
 * late still counts.
 */
async function expectNoNewSave(page: Page, word: number, saves: number) {
	expect(await reader.lastSavedWord(page)).toBe(word);
	expect(await reader.saveRequestCount(page)).toBe(saves);
}

async function expectAnchoredWithoutSave(page: Page, word: number, saves: number, kept?: KeptLine) {
	await expectLineOnTop(page, word, kept);
	await reader.waitPositionQuiet(page);
	await expectNoNewSave(page, word, saves);
}

/** Leaves through in-app back, which runs the reader's unmount flush. */
async function leaveToLibrary(page: Page) {
	// The unmount flush has committed: no late save lands in a later check.
	await reader.leaveFlushed(page);
}

/** A reopen at once returns to the book's held session, which shows the word where it kept it. */
async function expectReopensAt(
	page: Page,
	title: string,
	word: number,
	saves: number,
	kept: KeptLine,
) {
	await expectNoNewSave(page, word, saves);
	await leaveToLibrary(page);
	expect(await reader.lastSavedWord(page)).toBe(word);
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await expectLineOnTop(page, word, kept);
}

for (const change of CHANGES) {
	const size = change.viewport === PHONE ? "phone" : "wide";
	test(`${change.name} on a ${size} screen keeps the reading line on top and saves nothing`, async ({
		page,
	}) => {
		const word = await openMidChapter(page, change.viewport);
		const saves = await reader.saveRequestCount(page);
		const before = await layoutOf(page, word);
		const kept = await keptLineOf(page, word);

		await change.apply(page);

		await expect.poll(() => layoutOf(page, word)).not.toBe(before);
		await expectAnchoredWithoutSave(page, word, saves, kept);
		await expectReopensAt(page, BIG_BOOK_TITLE, word, saves, kept);
	});
}

test("a narrower window keeps the reading line on top", async ({ page }) => {
	const word = await openMidChapter(page, PHONE);
	const saves = await reader.saveRequestCount(page);
	const before = await layoutOf(page, word);
	const kept = await keptLineOf(page, word);

	await page.setViewportSize({ width: 320, height: PHONE.height });

	await expect.poll(() => layoutOf(page, word)).not.toBe(before);
	await expectAnchoredWithoutSave(page, word, saves, kept);
});

test("a change arriving while a reopened book is still landing keeps the line, then scrolling saves", async ({
	page,
}) => {
	const word = await openMidChapter(page, PHONE);
	const kept = await keptLineOf(page, word);
	await leaveToLibrary(page);
	const saves = await reader.saveRequestCount(page);

	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await applyRemoteSettings(page, { readerFontSize: 24 });

	await expect.poll(() => wordStyle(page)).toMatch(/^24px\|/);
	await expectAnchoredWithoutSave(page, word, saves, kept);
	// The re-anchor must hand the next real scroll its save, not swallow it.
	const savePending = reader.waitForNextSave(page);
	await reader.wheel(page, 300);
	await savePending;
	expect(await reader.lastSavedWord(page)).toBe(await reader.scrollModeTopWord(page));
});

test("scrolling right after a font change saves the new top word", async ({ page }) => {
	const word = await openMidChapter(page, PHONE);
	let clickedAt = 0;
	await clickInAppearance(page, async (p) => {
		await stepperIncrease(p, "Text size").click();
		clickedAt = Date.now();
	});
	// The case's own timing: a scroll 200ms after the change, while it still reflows.
	await page.waitForTimeout(Math.max(0, clickedAt + 200 - Date.now()));

	const savePending = reader.waitForNextSave(page);
	await reader.wheel(page, 800);
	await savePending;
	await reader.waitPositionQuiet(page);

	const top = await reader.scrollModeTopWord(page);
	expect(top).toBeGreaterThan(word);
	expect(await reader.lastSavedWord(page)).toBe(top);
});

/**
 * Chapter titles are paragraphs without word spans, and re-measure by more than
 * body text when the font changes. A Contents jump to chapter 2 commits the title's
 * first word.
 */
test("a font change next to a chapter break keeps the reading line on top and saves nothing", async ({
	page,
}) => {
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);
	await reader.moveToChapter(page, "2: Second");
	await expect(reader.heading(page, "TITLE 2")).toBeInViewport({ timeout: 5000 });
	// The jump's own settle may still be on its way.
	await reader.waitPastJumpGuard(page);
	const word = await reader.lastSavedWord(page);
	const saves = await reader.saveRequestCount(page);
	const kept = await keptLineOf(page, word);

	await reader.increaseFontSize(page);
	await reader.increaseFontSize(page);

	await expectAnchoredWithoutSave(page, word, saves, kept);
	await expectReopensAt(page, title, word, saves, kept);
});

const LONG_TITLE = "Long Paragraphs";

/** Paragraphs many lines long, so a settle lands mid-paragraph rather than on a start. */
function longParagraphsFixture(): EpubFixture {
	const words = (n: number) => Array.from({ length: 160 }, (_, i) => `word${n}x${i}`).join(" ");
	const body = Array.from({ length: 40 }, (_, n) => `<p>${words(n)}</p>`).join("");
	return {
		title: LONG_TITLE,
		chapters: [{ id: "c1", href: "c1.htm", body }],
		navPoints: [{ label: "1: Start", href: "c1.htm" }],
	};
}

/** The start of the paragraph holding `word`. */
async function paragraphStartOf(page: Page, word: number): Promise<number | null> {
	await reader.boxOfWord(page, word);
	return page.evaluate((word) => {
		const words = window.__e2eWords;
		const para = [
			...document.querySelectorAll<HTMLElement>("[data-testid=reader-text] .lf-section p"),
		].find(
			(p) =>
				(words?.firstIn(p) ?? Number.POSITIVE_INFINITY) <= word && (words?.lastIn(p) ?? -1) >= word,
		);
		return para ? (words?.firstIn(para) ?? null) : null;
	}, word);
}

/**
 * Wheels like a mouse, a few notches, and waits the settle out instead of reacting
 * to the save; again while the settle lands on a paragraph's first line.
 */
async function settleMidParagraph(page: Page): Promise<number> {
	for (let attempt = 0; attempt < 5; attempt++) {
		const settles = await reader.settleCount(page);
		for (let i = 0; i < 3; i++) {
			await reader.wheel(page, 100);
			await page.waitForTimeout(80);
		}
		await reader.waitForSettleAbove(page, settles);
		await reader.waitPositionQuiet(page);
		const word = await reader.lastSavedWord(page);
		if ((await paragraphStartOf(page, word)) !== word) break;
	}
	const word = await reader.lastSavedWord(page);
	const paragraphStart = await paragraphStartOf(page, word);
	expect(paragraphStart).not.toBeNull();
	expect(paragraphStart).not.toBe(word);
	return word;
}

test("a font size step down after a mid-paragraph settle on a phone keeps that word", async ({
	page,
}) => {
	await page.setViewportSize(PHONE);
	await seedFixture(page, longParagraphsFixture(), "long.epub");
	await openBookFromLibrary(page, LONG_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	await reader.wheel(page, 3000);
	const word = await settleMidParagraph(page);
	const saves = await reader.saveRequestCount(page);
	const kept = await keptLineOf(page, word);

	await clickInAppearance(page, (p) => stepperDecrease(p, "Text size").click());

	await expectAnchoredWithoutSave(page, word, saves, kept);
	await expectReopensAt(page, LONG_TITLE, word, saves, kept);
});

// The settle here takes a line partly above the top edge, which the step down keeps (LESE-333).
test("after a fresh load with custom reader settings, a step down keeps the settled word", async ({
	page,
}) => {
	await page.setViewportSize(WIDE);
	await seedFixture(page, longParagraphsFixture(), "long.epub");
	await applyRemoteSettings(page, {
		readerFontFamily: "serif",
		readerLineSpacing: 2,
		readerMargin: 28,
		readerFontSize: 28,
	});
	await openBookFromLibrary(page, LONG_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	await reader.wheel(page, 3000);
	await settleMidParagraph(page);
	await page.reload();
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);

	const word = await settleMidParagraph(page);
	const saves = await reader.saveRequestCount(page);
	const kept = await keptLineOf(page, word);
	expect(kept.offset, "the settled line starts above the top edge").toBeLessThan(0);

	await clickInAppearance(page, (p) => stepperDecrease(p, "Text size").click());

	await expectAnchoredWithoutSave(page, word, saves, kept);
});
