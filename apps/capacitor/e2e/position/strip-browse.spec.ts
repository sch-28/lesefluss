import { type CDPSession, expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { type PageBookFixture, smallComic, webtoon } from "../helpers/page-book-fixtures";
import { importAndOpen } from "../helpers/page-view-perf";
import { PHONE } from "./fixtures";

/**
 * Part 3 §17 C9x (LESE-334): a page book in Scroll on a phone, by CDP touch. A move faster than
 * reading browses as text does: no save, no finish; reading pace saves.
 */

type Row = { word_position: number; finished_at: number | null };

const strip = (page: Page) => page.getByTestId("reader-strip");
const saveRequests = (page: Page) => page.evaluate(() => window.__lesefluss_e2e_saveRequests ?? 0);
const scrollTop = (page: Page) => strip(page).evaluate((el) => el.scrollTop);
const query = <T>(page: Page, sql: string) =>
	page.evaluate(async (q) => (await window.__lesefluss_e2e_db?.query(q)) ?? [], sql) as Promise<
		T[]
	>;
const row = async (page: Page, id: string) =>
	(await query<Row>(page, `SELECT word_position, finished_at FROM books WHERE id = '${id}'`))[0];

async function openInScroll(page: Page, book: PageBookFixture) {
	const { bookId } = await importAndOpen(page, book, true);
	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "scroll"),
		bookId,
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(strip(page)).toBeVisible({ timeout: 30_000 });
	return bookId;
}

async function touch(cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", y?: number) {
	await cdp.send("Input.dispatchTouchEvent", {
		type,
		touchPoints:
			y === undefined ? [] : [{ x: PHONE.width / 2, y, radiusX: 1, radiusY: 1, force: 1 }],
	});
}

/** A finger drags the strip up by `px` in about half a second and rests before it lifts: no fling. */
async function drag(cdp: CDPSession, page: Page, px: number) {
	const before = await scrollTop(page);
	await touch(cdp, "touchStart", 650);
	for (let i = 1; i <= 20; i++) {
		await touch(cdp, "touchMove", 650 - (px * i) / 20);
		await page.waitForTimeout(25);
	}
	await page.waitForTimeout(200);
	await touch(cdp, "touchEnd");
	await expect.poll(() => scrollTop(page)).toBeGreaterThan(before);
}

/** Quick swipes up, each lifted at speed so the strip flings on, until `done` or 80 swipes. */
async function fling(cdp: CDPSession, page: Page, done: () => Promise<boolean>) {
	for (let i = 0; i < 80 && !(await done()); i++) {
		await touch(cdp, "touchStart", 750);
		for (let y = 650; y >= 50; y -= 150) await touch(cdp, "touchMove", y);
		await touch(cdp, "touchEnd");
		await page.waitForTimeout(60);
	}
}

const atEnd = (page: Page) =>
	strip(page).evaluate((el) => el.scrollTop >= el.scrollHeight - el.clientHeight - 1);

/** Three screens read at a pace of one every 2.5 s, each saved. */
async function readThreeScreens(cdp: CDPSession, page: Page) {
	for (let i = 0; i < 3; i++) {
		const saves = await saveRequests(page);
		await page.waitForTimeout(2500);
		await drag(cdp, page, 500);
		await expect.poll(() => saveRequests(page)).toBeGreaterThan(saves);
	}
}

const leave = async (page: Page) => {
	await page.goto("/tabs/library");
	await page.waitForTimeout(1500);
};

test.describe("phone", () => {
	test.use({ viewport: PHONE, hasTouch: true, isMobile: true });
	test.setTimeout(240_000);

	test("C9x: a fling to the end and a close leave the place and the finish where reading stopped", async ({
		page,
	}) => {
		const bookId = await openInScroll(page, webtoon());
		const cdp = await page.context().newCDPSession(page);
		await readThreeScreens(cdp, page);
		await page.waitForTimeout(1500);
		const read = await row(page, bookId);
		const saves = await saveRequests(page);

		await fling(cdp, page, () => atEnd(page));
		await expect(page.getByTestId("book-end-finish")).toBeVisible({ timeout: 15_000 });
		await expect(page.getByRole("button", { name: "Mark as finished" })).toBeVisible();
		await page.waitForTimeout(1500);
		expect(await saveRequests(page)).toBe(saves);
		expect(await row(page, bookId)).toEqual(read);

		await leave(page);
		expect(await row(page, bookId)).toEqual(read);
		await cdp.detach();
	});

	test("C9x: reading on at the flung-to spot makes it the place again", async ({ page }) => {
		const bookId = await openInScroll(page, webtoon());
		const cdp = await page.context().newCDPSession(page);
		await readThreeScreens(cdp, page);
		await page.waitForTimeout(1500);
		const read = await row(page, bookId);
		const saves = await saveRequests(page);

		await fling(cdp, page, async () => (await scrollTop(page)) > 40_000);
		await page.waitForTimeout(1500);
		expect(await saveRequests(page)).toBe(saves);
		// I12d: a minute and three forward reading-paced settles.
		for (let i = 0; i < 4; i++) {
			await page.waitForTimeout(21_000);
			await drag(cdp, page, 500);
		}
		await expect.poll(() => saveRequests(page), { timeout: 10_000 }).toBeGreaterThan(saves);
		const resumed = await row(page, bookId);
		expect(resumed.word_position).toBeGreaterThan(read.word_position + 20_000);
		expect(resumed.finished_at).toBeNull();
		await cdp.detach();
	});

	test("C9x: scrolling at reading pace saves every rest and the last page finishes the book", async ({
		page,
	}) => {
		const bookId = await openInScroll(page, smallComic());
		const cdp = await page.context().newCDPSession(page);
		let last = -1;
		while (!(await atEnd(page))) {
			const saves = await saveRequests(page);
			await page.waitForTimeout(2500);
			await drag(cdp, page, 500);
			// A last short step onto the end may land on the place already saved.
			if (await atEnd(page)) break;
			await expect.poll(() => saveRequests(page)).toBeGreaterThan(saves);
			await expect.poll(async () => (await row(page, bookId)).word_position).toBeGreaterThan(last);
			last = (await row(page, bookId)).word_position;
		}
		await expect.poll(async () => (await row(page, bookId)).finished_at).not.toBeNull();
		expect(Math.floor((await row(page, bookId)).word_position / 1000)).toBe(5);
		await cdp.detach();
	});
});
