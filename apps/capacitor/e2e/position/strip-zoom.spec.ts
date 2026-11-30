import { type CDPSession, expect, type Page } from "@playwright/test";
import { test } from "../helpers/framed-page";
import { smallComic } from "../helpers/page-book-fixtures";
import { importAndOpen } from "../helpers/page-view-perf";
import { PHONE } from "./fixtures";

/**
 * Part 3 §17 C10f: zoom on the webtoon strip is view state. Real touch through
 * CDP on a phone, Ctrl + wheel on a desktop: the saved row and its reading
 * sessions stay byte-identical, and back at fit the strip is where it was.
 */

type Point = { x: number; y: number };
type SaveWindow = Window & { __lesefluss_e2e_saveRequests?: number };

const strip = (page: Page) => page.getByTestId("reader-strip");
const zoomOf = async (page: Page) => Number(await strip(page).getAttribute("data-zoom"));
const scrollOf = (page: Page) =>
	strip(page).evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
const saveRequests = (page: Page) =>
	page.evaluate(() => (window as unknown as SaveWindow).__lesefluss_e2e_saveRequests ?? 0);
const storedRow = (page: Page, bookId: string) =>
	page.evaluate(async (id) => {
		const db = window.__lesefluss_e2e_db;
		const book = await db?.query(`SELECT * FROM books WHERE id = '${id}'`);
		const sessions = await db?.query(
			`SELECT COUNT(*) AS n FROM reading_sessions WHERE book_id = '${id}'`,
		);
		return JSON.stringify({ book, sessions });
	}, bookId);

/** Opens the six-page comic in Scroll, scrolled into its first page and saved there. */
async function openScrolled(page: Page): Promise<string> {
	const { bookId } = await importAndOpen(page, smallComic(), true);
	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "scroll"),
		bookId,
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(strip(page)).toBeVisible({ timeout: 30_000 });
	const box = await strip(page).boundingBox();
	if (!box) throw new Error("no strip");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.wheel(0, 300);
	await expect.poll(async () => (await scrollOf(page)).top).toBeGreaterThan(200);
	await expect.poll(() => saveRequests(page)).toBeGreaterThan(0);
	// The wheel's settle is written; what follows must add nothing to it.
	await page.waitForTimeout(1500);
	return bookId;
}

async function touch(
	cdp: CDPSession,
	type: "touchStart" | "touchMove" | "touchEnd",
	points: Point[],
) {
	await cdp.send("Input.dispatchTouchEvent", {
		type,
		touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id, radiusX: 1, radiusY: 1, force: 1 })),
	});
}

/** Two fingers about `mid`, from `from` px apart to `to`, in small steps. */
async function pinch(cdp: CDPSession, mid: Point, from: number, to: number) {
	const at = (d: number) => [
		{ x: mid.x - d / 2, y: mid.y },
		{ x: mid.x + d / 2, y: mid.y },
	];
	await touch(cdp, "touchStart", at(from));
	for (let i = 1; i <= 10; i++) await touch(cdp, "touchMove", at(from + ((to - from) * i) / 10));
	await touch(cdp, "touchEnd", []);
}

/** One finger straight sideways, by `dx`. */
async function panSideways(cdp: CDPSession, from: Point, dx: number) {
	await touch(cdp, "touchStart", [from]);
	for (let i = 1; i <= 10; i++)
		await touch(cdp, "touchMove", [{ x: from.x + (dx * i) / 10, y: from.y }]);
	await touch(cdp, "touchEnd", []);
}

test.describe("phone", () => {
	test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

	test("C10f: a pinch in, a pan and a pinch out leave the saved row, its sessions and the place unchanged", async ({
		page,
	}) => {
		const bookId = await openScrolled(page);
		const before = await storedRow(page, bookId);
		const requests = await saveRequests(page);
		const place = await scrollOf(page);
		const box = await strip(page).boundingBox();
		if (!box) throw new Error("no strip");
		const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const cdp = await page.context().newCDPSession(page);

		await pinch(cdp, mid, 80, 240);
		await expect.poll(() => zoomOf(page)).toBeGreaterThan(150);
		const zoomed = await scrollOf(page);
		await panSideways(cdp, { x: mid.x + 100, y: mid.y }, -150);
		await expect.poll(async () => (await scrollOf(page)).left).toBeGreaterThan(zoomed.left);
		expect((await scrollOf(page)).top).toBe(zoomed.top);

		await pinch(cdp, mid, 300, 40);
		await expect.poll(() => zoomOf(page)).toBe(100);
		// Back at fit the saved place, a permille of its page, goes on top: within a pixel of the scroll.
		await expect
			.poll(async () => Math.abs((await scrollOf(page)).top - place.top))
			.toBeLessThanOrEqual(1);
		expect((await scrollOf(page)).left).toBe(0);
		await page.waitForTimeout(1500);
		expect(await saveRequests(page)).toBe(requests);
		expect(await storedRow(page, bookId)).toBe(before);
		await cdp.detach();
	});
});

test.describe("desktop", () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test("C10f: Ctrl + wheel zooms in and back out, leaving the saved row and the place unchanged", async ({
		page,
	}) => {
		const bookId = await openScrolled(page);
		const before = await storedRow(page, bookId);
		const requests = await saveRequests(page);
		const place = await scrollOf(page);

		await page.keyboard.down("Control");
		await page.mouse.wheel(0, -200);
		await expect.poll(() => zoomOf(page)).toBeGreaterThan(150);
		await page.mouse.wheel(0, 400);
		await page.keyboard.up("Control");
		await expect.poll(() => zoomOf(page)).toBe(100);
		await expect
			.poll(async () => Math.abs((await scrollOf(page)).top - place.top))
			.toBeLessThanOrEqual(1);
		await page.waitForTimeout(1500);
		expect(await saveRequests(page)).toBe(requests);
		expect(await storedRow(page, bookId)).toBe(before);
	});
});
