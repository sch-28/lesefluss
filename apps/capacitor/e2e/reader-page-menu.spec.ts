import { type CDPSession, expect, type Page, test } from "@playwright/test";
import { smallComic } from "./helpers/page-book-fixtures";
import { importAndOpen } from "./helpers/page-view-perf";
import { editor, marksOf, openPages, shownPage } from "./helpers/pdf-pages";
import { emulateTextZoom } from "./helpers/text-zoom";
import { reader } from "./page-objects/reader";
import { openPageBookInScroll, PHONE, pageStrip } from "./position/fixtures";

/** The menu of a long press or a right click on a page book's page (LESE-433, LESE-434). */

type At = { x: number; y: number };

const menu = (page: Page) => page.getByTestId("page-menu");
const entry = (page: Page, name: string) => menu(page).getByRole("menuitem", { name });
const mark = (page: Page) => page.getByTestId("page-menu-mark");
const shownComicPage = (page: Page) =>
	page.locator('[data-testid="page-view-page"][data-status="drawn"]').first();
const saveRequests = (page: Page) => page.evaluate(() => window.__lesefluss_e2e_saveRequests ?? 0);

async function openComic(page: Page) {
	const { bookId } = await importAndOpen(page, smallComic(), true);
	await page.evaluate((id) => {
		localStorage.setItem(`lesefluss:page-layout:${id}`, "single");
		localStorage.setItem("lesefluss:draw-hint-seen", "1");
	}, bookId);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(shownComicPage(page)).toBeVisible({ timeout: 20_000 });
	return bookId;
}

const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: At[] = []) =>
	cdp.send("Input.dispatchTouchEvent", {
		type,
		touchPoints: points.map((at, id) => ({ ...at, id })),
	});

async function longPress(page: Page, cdp: CDPSession, at: At) {
	await touch(cdp, "touchStart", [at]);
	await page.waitForTimeout(700);
	await touch(cdp, "touchEnd");
}

/** Holds until the menu is there: a text PDF's opens only once the page's words are read. */
async function openByHold(page: Page, cdp: CDPSession, at: At) {
	await touch(cdp, "touchStart", [at]);
	await expect(menu(page)).toBeVisible();
	await touch(cdp, "touchEnd");
}

async function expectMarkAt(page: Page, at: At) {
	await expect(mark(page)).toHaveCount(1);
	await expect(mark(page)).toBeVisible();
	const centre = async () => {
		const box = await mark(page).boundingBox();
		return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	await expect.poll(async () => Math.abs(((await centre())?.x ?? 0) - at.x)).toBeLessThan(2);
	await expect.poll(async () => Math.abs(((await centre())?.y ?? 0) - at.y)).toBeLessThan(2);
}

/** Holds with the menu open until it moved there, then lifts: it stays, with nothing chosen. */
async function moveByHold(page: Page, cdp: CDPSession, at: At) {
	await touch(cdp, "touchStart", [at]);
	await expectMarkAt(page, at);
	await touch(cdp, "touchEnd");
	await page.waitForTimeout(400);
	await expect(menu(page)).toBeVisible();
	await expectMarkAt(page, at);
}

async function spot(page: Page, side: number, height: number): Promise<At> {
	const box = await shownPage(page);
	return { x: box.x + box.width * side, y: box.y + box.height * height };
}

async function expectOnScreen(page: Page) {
	const box = await menu(page).boundingBox();
	const view = page.viewportSize();
	if (!box || !view) throw new Error("no menu");
	const gutter = 16;
	expect(box.x).toBeGreaterThanOrEqual(gutter);
	expect(box.y).toBeGreaterThanOrEqual(gutter);
	expect(box.x + box.width).toBeLessThanOrEqual(view.width - gutter);
	expect(box.y + box.height).toBeLessThanOrEqual(view.height - gutter);
	return box;
}

test.describe("by touch", () => {
	test.use({ viewport: PHONE, hasTouch: true });

	test("a held finger on a comic page bookmarks it, and removing offers Undo; the place never moves", async ({
		page,
	}) => {
		const bookId = await openComic(page);
		const cdp = await page.context().newCDPSession(page);
		const saves = await saveRequests(page);
		const bookmarks = () =>
			page.evaluate(
				async (id) =>
					((await window.__lesefluss_e2e_db?.query(
						`SELECT word FROM bookmarks WHERE book_id = '${id}' AND deleted = 0`,
					)) ?? []) as { word: number }[],
				bookId,
			);
		const at = { x: 195, y: 400 };
		await openByHold(page, cdp, at);
		await expect(menu(page).getByRole("menuitem")).toHaveText([
			"Bookmark this page",
			"Add note",
			"Draw",
		]);
		const box = await expectOnScreen(page);
		expect(Math.abs(box.y - at.y), "at the finger").toBeLessThan(24);
		await entry(page, "Bookmark this page").tap();
		await expect(menu(page)).toHaveCount(0);
		await expect.poll(async () => (await bookmarks()).length).toBe(1);
		await expect(page.getByText("Page 1 bookmarked")).toBeVisible();

		await openByHold(page, cdp, at);
		await entry(page, "Remove bookmark").tap();
		await page.getByRole("button", { name: "Undo" }).click();
		await openByHold(page, cdp, at);
		await expect(entry(page, "Remove bookmark")).toBeVisible();
		await page.keyboard.press("Escape");
		expect(await bookmarks()).toHaveLength(1);
		await expect(shownComicPage(page)).toHaveAttribute("aria-label", "Page 1 of 6");
		expect(await saveRequests(page)).toBe(saves);
	});

	test("a finger that moves, a second finger and the drawing bar open no menu, and a tap outside only closes it", async ({
		page,
	}) => {
		await openComic(page);
		const cdp = await page.context().newCDPSession(page);
		await touch(cdp, "touchStart", [{ x: 195, y: 400 }]);
		await touch(cdp, "touchMove", [{ x: 215, y: 400 }]);
		await page.waitForTimeout(550);
		await expect(menu(page)).toHaveCount(0);
		await touch(cdp, "touchMove", [{ x: 195, y: 400 }]);
		await touch(cdp, "touchEnd");

		await touch(cdp, "touchStart", [{ x: 150, y: 400 }]);
		await touch(cdp, "touchStart", [
			{ x: 150, y: 400 },
			{ x: 240, y: 400 },
		]);
		await page.waitForTimeout(550);
		await expect(menu(page)).toHaveCount(0);
		await touch(cdp, "touchEnd");

		await openByHold(page, cdp, { x: 195, y: 300 });
		await expect(menu(page)).toBeVisible();
		await page.touchscreen.tap(370, 700);
		await expect(menu(page)).toHaveCount(0);
		await expect(shownComicPage(page), "the closing tap turns nothing").toHaveAttribute(
			"aria-label",
			"Page 1 of 6",
		);

		await openByHold(page, cdp, { x: 195, y: 300 });
		await entry(page, "Draw").tap();
		await expect(page.getByTestId("draw-tool")).toBeVisible();
		await longPress(page, cdp, { x: 195, y: 300 });
		await expect(menu(page)).toHaveCount(0);
	});

	for (const cropMargins of [false, true])
		test(`Add note writes at the pressed spot${cropMargins ? " with the margins cropped" : ""}, whole and zoomed`, async ({
			page,
		}) => {
			const bookId = await openPages(page, { cropMargins, hasGap: true });
			const cdp = await page.context().newCDPSession(page);
			let written = 0;
			const writeAt = async (at: At) => {
				await openByHold(page, cdp, at);
				await expectOnScreen(page);
				await entry(page, "Add note").tap();
				await expect(editor(page)).toBeFocused();
				await page.keyboard.type(`note ${written}`);
				const paper = await editor(page).boundingBox();
				if (!paper) throw new Error("no note");
				expect(at.x, "the note is under the press").toBeGreaterThanOrEqual(paper.x - 2);
				expect(at.x).toBeLessThanOrEqual(paper.x + paper.width + 2);
				expect(Math.abs(at.y - (paper.y + paper.height / 2))).toBeLessThan(60);
				await page.getByRole("button", { name: "Done" }).tap();
				await expect(editor(page)).toHaveCount(0);
				written++;
				await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(written);
			};
			for (const [i, side] of [0.06, 0.5, 0.95].entries())
				await writeAt(await spot(page, side, 0.42 + i * 0.1));

			const middle = await spot(page, 0.5, 0.72);
			await page.touchscreen.tap(middle.x, middle.y);
			await page.touchscreen.tap(middle.x, middle.y);
			await expect.poll(async () => (await shownPage(page)).width).toBeGreaterThan(500);
			await writeAt({ x: 60, y: 400 });
		});

	test("a finger held elsewhere moves the open menu and its mark; a tap or a hold off the page only closes", async ({
		page,
	}) => {
		const bookId = await openComic(page);
		const cdp = await page.context().newCDPSession(page);
		const saves = await saveRequests(page);
		const first = { x: 195, y: 300 };
		await openByHold(page, cdp, first);
		await expectMarkAt(page, first);
		for (const at of [
			{ x: 60, y: 560 },
			{ x: 350, y: 250 },
			{ x: 120, y: 480 },
		]) {
			await moveByHold(page, cdp, at);
			const box = await expectOnScreen(page);
			expect(Math.abs(box.y - at.y), "the menu is at the new spot").toBeLessThan(24);
		}
		await page.touchscreen.tap(370, 700);
		await expect(menu(page)).toHaveCount(0);
		await expect(mark(page)).toHaveCount(0);

		const box = await shownComicPage(page).boundingBox();
		if (!box) throw new Error("no page");
		for (const off of [
			{ x: 195, y: box.y + box.height + 6 },
			{ x: 195, y: 20 },
		]) {
			await openByHold(page, cdp, first);
			await touch(cdp, "touchStart", [off]);
			await expect(menu(page)).toHaveCount(0);
			await page.waitForTimeout(300);
			await touch(cdp, "touchEnd");
			await page.waitForTimeout(400);
			await expect(menu(page)).toHaveCount(0);
			await expect(mark(page)).toHaveCount(0);
		}
		await expect(shownComicPage(page), "nothing turned").toHaveAttribute(
			"aria-label",
			"Page 1 of 6",
		);
		const draw = page.getByTestId("draw-start");
		const header = await draw.boundingBox();
		if (!header) throw new Error("no draw button");
		await openByHold(page, cdp, first);
		await touch(cdp, "touchStart", [
			{ x: header.x + header.width / 2, y: header.y + header.height / 2 },
		]);
		await expect(menu(page)).toHaveCount(0);
		await touch(cdp, "touchEnd");
		await page.waitForTimeout(400);
		await expect(draw, "the lift taps nothing").toBeVisible();
		expect(await saveRequests(page)).toBe(saves);

		await openByHold(page, cdp, first);
		await moveByHold(page, cdp, { x: 120, y: 480 });
		await entry(page, "Add note").tap();
		await expect(editor(page)).toBeFocused();
		await expect(mark(page)).toHaveCount(0);
		await page.keyboard.type("moved");
		const paper = await editor(page).boundingBox();
		if (!paper) throw new Error("no note");
		expect(Math.abs(480 - (paper.y + paper.height / 2))).toBeLessThan(60);
		expect(120).toBeGreaterThanOrEqual(paper.x - 2);
		expect(120).toBeLessThanOrEqual(paper.x + paper.width + 2);
		await page.getByRole("button", { name: "Done", exact: true }).tap();
		await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(1);
	});

	test("the mark is at the finger on a cropped and zoomed page", async ({ page }) => {
		await openPages(page, { cropMargins: true, hasGap: true });
		const cdp = await page.context().newCDPSession(page);
		await openByHold(page, cdp, await spot(page, 0.06, 0.5));
		await expectMarkAt(page, await spot(page, 0.06, 0.5));
		await moveByHold(page, cdp, await spot(page, 0.95, 0.62));
		await page.keyboard.press("Escape");
		await expect(menu(page)).toHaveCount(0);
		const middle = await spot(page, 0.5, 0.72);
		await page.touchscreen.tap(middle.x, middle.y);
		await page.touchscreen.tap(middle.x, middle.y);
		await expect.poll(async () => (await shownPage(page)).width).toBeGreaterThan(500);
		await openByHold(page, cdp, { x: 60, y: 400 });
		await expectMarkAt(page, { x: 60, y: 400 });
	});

	test("lifting a finger that drifted picks no entry, and a note leaves Draw its pen", async ({
		page,
	}) => {
		await openComic(page);
		const cdp = await page.context().newCDPSession(page);
		for (const [y, drift] of [
			[400, 14],
			[660, -14],
		]) {
			await touch(cdp, "touchStart", [{ x: 195, y }]);
			await page.waitForTimeout(550);
			await touch(cdp, "touchMove", [{ x: 195, y: y + drift }]);
			await touch(cdp, "touchEnd");
			await page.waitForTimeout(400);
			await expect(menu(page)).toBeVisible();
			await page.keyboard.press("ArrowDown");
			await expect(menu(page).getByRole("menuitem").first()).toBeFocused();
			await page.keyboard.press("Escape");
			await expect(menu(page)).toHaveCount(0);
		}
		const saves = await saveRequests(page);
		await openByHold(page, cdp, { x: 195, y: 400 });
		await entry(page, "Add note").tap();
		await expect(editor(page)).toBeFocused();
		await page.getByRole("button", { name: "Done", exact: true }).tap();
		await openByHold(page, cdp, { x: 195, y: 400 });
		await entry(page, "Draw").tap();
		await expect(page.getByRole("button", { name: "Tool: Pen" })).toBeVisible();
		expect(await saveRequests(page), "the place is not saved").toBe(saves);
	});

	test("in Scroll a held finger opens it on the page under the finger, and a scroll opens nothing", async ({
		page,
	}) => {
		await openPageBookInScroll(page, smallComic());
		const cdp = await page.context().newCDPSession(page);
		const top = () => pageStrip(page).evaluate((el) => el.scrollTop);
		const before = await top();
		await touch(cdp, "touchStart", [{ x: 195, y: 650 }]);
		for (let y = 630; y >= 250; y -= 20) await touch(cdp, "touchMove", [{ x: 195, y }]);
		await page.waitForTimeout(550);
		await touch(cdp, "touchEnd");
		await expect.poll(top).toBeGreaterThan(before + 200);
		await expect(menu(page)).toHaveCount(0);
		await openByHold(page, cdp, { x: 195, y: 500 });
		await expect(menu(page)).toHaveAccessibleName("Page 2");
		await expectOnScreen(page);
		const held = await top();
		await touch(cdp, "touchStart", [{ x: 195, y: 750 }]);
		await touch(cdp, "touchMove", [{ x: 195, y: 650 }]);
		await touch(cdp, "touchEnd");
		expect(await top(), "the pages rest under the open menu").toBe(held);
		await moveByHold(page, cdp, { x: 195, y: 300 });
		await touch(cdp, "touchStart", [{ x: 195, y: 750 }]);
		await touch(cdp, "touchMove", [{ x: 195, y: 650 }]);
		await touch(cdp, "touchEnd");
		expect(await top(), "and under a moved one").toBe(held);
		await page.touchscreen.tap(195, 750);
		await expect(menu(page)).toHaveCount(0);
		expect(await top()).toBe(held);
	});

	test("a held word selects, and opens no menu", async ({ page }) => {
		await openPages(page, { cropMargins: false });
		const cdp = await page.context().newCDPSession(page);
		// Linking the pages to their text ends a selection made before it is done.
		await page.getByRole("button", { name: "More actions" }).tap();
		const sheet = page.getByRole("dialog");
		await expect(sheet.getByRole("button", { name: "Bookmark here" })).toBeEnabled();
		await page.keyboard.press("Escape");
		await expect(sheet).toHaveCount(0);
		await longPress(page, cdp, await spot(page, 0.42, 0.4));
		const selection = page.getByRole("toolbar", { name: "Selection" });
		await expect(selection).toBeVisible();
		await expect(menu(page)).toHaveCount(0);
		await page.touchscreen.tap(195, 780);
		await expect(selection).toHaveCount(0);

		await openByHold(page, cdp, await spot(page, 0.02, 0.9));
		await longPress(page, cdp, await spot(page, 0.42, 0.4));
		await expect(selection, "with the menu open too").toBeVisible();
		await expect(menu(page)).toHaveCount(0);

		await page.keyboard.press("a");
		await expect(page.getByRole("dialog")).toBeVisible();
		await expect(selection, "an open sheet takes the bar away").toHaveCount(0);
	});
});

test.describe("on a short phone (LESE-442)", () => {
	test.use({ viewport: { width: 390, height: 600 }, hasTouch: true });

	const pageBox = async (page: Page, name: string) => {
		const box = await page.getByRole("img", { name }).boundingBox();
		if (!box) throw new Error(`no ${name}`);
		return box;
	};
	const startDrawing = async (page: Page) => {
		await reader.pickAction(page, "Draw on pages");
		await expect(page.getByTestId("draw-dock")).toBeVisible();
	};
	const twoFingers = async (cdp: CDPSession, [from, ...ys]: number[]) => {
		const at = (y: number) => [
			{ x: 150, y },
			{ x: 250, y },
		];
		await touch(cdp, "touchStart", at(from));
		for (const y of ys) await touch(cdp, "touchMove", at(y));
		await touch(cdp, "touchEnd");
	};
	const expectFootCovered = async (page: Page, name: string) => {
		const box = await pageBox(page, name);
		const dock = await page.getByTestId("draw-dock").boundingBox();
		expect(box.y + box.height, "the controls cover the page's foot at first").toBeGreaterThan(
			dock?.y ?? Number.POSITIVE_INFINITY,
		);
	};
	/** A stroke along a page's last strip, which must lie clear above the drawing controls. */
	const drawAtFoot = async (page: Page, bookId: string, name: string) => {
		const box = await pageBox(page, name);
		const dock = await page.getByTestId("draw-dock").boundingBox();
		expect(box.y + box.height, "the page's foot is above the controls").toBeLessThan(dock?.y ?? 0);
		const y = box.y + box.height - 4;
		const cdp = await page.context().newCDPSession(page);
		await touch(cdp, "touchStart", [{ x: 120, y }]);
		for (const x of [160, 200, 240]) await touch(cdp, "touchMove", [{ x, y }]);
		await touch(cdp, "touchEnd");
		await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(1);
		const { pts } = JSON.parse((await marksOf(page, bookId))[0].geom) as { pts: number[] };
		expect(pts[1], "kept in the page's last strip").toBeGreaterThan(9800);
	};

	test("single pages: two fingers bring the page's foot above the drawing controls, and Done puts the page back", async ({
		page,
	}) => {
		const bookId = await openComic(page);
		const saved = await reader.savedRow(page, bookId);
		const saves = await saveRequests(page);
		const rest = await pageBox(page, "Page 1 of 6");
		await startDrawing(page);
		await expectFootCovered(page, "Page 1 of 6");
		expect(await pageBox(page, "Page 1 of 6"), "drawing starts with the page in place").toEqual(
			rest,
		);

		const cdp = await page.context().newCDPSession(page);
		await twoFingers(cdp, [400, 360, 320, 280, 240]);
		await drawAtFoot(page, bookId, "Page 1 of 6");
		expect((await pageBox(page, "Page 1 of 6")).width, "not zoomed").toBeCloseTo(rest.width, 0);

		await page.getByRole("button", { name: "Done", exact: true }).tap();
		await expect(page.getByTestId("draw-dock")).toHaveCount(0);
		await expect.poll(() => pageBox(page, "Page 1 of 6")).toEqual(rest);
		expect(await saveRequests(page), "no position is saved").toBe(saves);
		expect(await reader.savedRow(page, bookId)).toEqual(saved);
	});

	test("single pages, with a mouse: Space and a drag bring the page's foot above the controls", async ({
		page,
	}) => {
		const bookId = await openComic(page);
		await startDrawing(page);
		await expectFootCovered(page, "Page 1 of 6");
		await page.mouse.move(200, 400);
		await page.keyboard.down("Space");
		await page.mouse.down();
		await page.mouse.move(200, 240, { steps: 5 });
		await page.mouse.up();
		await page.keyboard.up("Space");
		expect(await marksOf(page, bookId), "the drag draws nothing").toEqual([]);

		const box = await pageBox(page, "Page 1 of 6");
		const dock = await page.getByTestId("draw-dock").boundingBox();
		const y = box.y + box.height - 4;
		expect(y, "the page's foot is above the controls").toBeLessThan(dock?.y ?? 0);
		await page.mouse.move(120, y);
		await page.mouse.down();
		await page.mouse.move(240, y, { steps: 5 });
		await page.mouse.up();
		await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(1);
	});

	test("scroll layout: two fingers bring the last page's foot above the drawing controls, and Done saves no move", async ({
		page,
	}) => {
		const bookId = await openComic(page);
		await page.evaluate(
			(id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "scroll"),
			bookId,
		);
		await page.goto(`/tabs/reader/${bookId}`);
		await expect(shownComicPage(page)).toBeVisible({ timeout: 20_000 });
		const strip = page.getByTestId("reader-strip");
		const settles = await reader.settleCount(page);
		await strip.evaluate((el) => el.scrollTo(0, el.scrollHeight));
		const last = page.getByRole("img", { name: "Page 6 of 6" });
		await expect(last).toBeInViewport();
		await last.evaluate((el) => el.scrollIntoView({ block: "end" }));
		await expect(last).toHaveAttribute("data-status", "drawn");
		await reader.waitForSettleAbove(page, settles);
		const saved = await reader.savedRow(page, bookId);
		const saves = await saveRequests(page);
		await startDrawing(page);
		await expectFootCovered(page, "Page 6 of 6");
		const cdp = await page.context().newCDPSession(page);
		await twoFingers(cdp, [400, 360, 320, 280, 240]);
		await drawAtFoot(page, bookId, "Page 6 of 6");
		// Not a tap: Chromium drops one right after a stroke this quick, as it stops a fling.
		await page.getByRole("button", { name: "Done", exact: true }).click();
		await expect(page.getByTestId("draw-dock")).toHaveCount(0);
		expect(await saveRequests(page), "no position is saved").toBe(saves);
		expect(await reader.savedRow(page, bookId)).toEqual(saved);
	});

	test("the ⋯ sheet's rows scroll under a rule below its title", async ({ page }) => {
		await openPages(page, { cropMargins: false });
		await page.setViewportSize({ width: 390, height: 400 });
		await page.getByRole("button", { name: "More actions" }).tap();
		const rows = page.getByRole("dialog").locator(".overflow-y-auto");
		await expect(rows).toBeVisible();
		const rule = () => rows.evaluate((el) => getComputedStyle(el).borderTopColor);
		expect(await rule(), "none while the first row is at its place").toBe("rgba(0, 0, 0, 0)");
		await rows.evaluate((el) => el.scrollTo(0, 30));
		await expect.poll(rule).not.toBe("rgba(0, 0, 0, 0)");
		await rows.evaluate((el) => el.scrollTo(0, 0));
		await expect.poll(rule).toBe("rgba(0, 0, 0, 0)");
	});
});

test.describe("at 200 % text", () => {
	test.use({ viewport: PHONE, hasTouch: true });

	test("the menu stays on the screen from every corner, its rows tall enough to tap", async ({
		page,
	}) => {
		await emulateTextZoom(page, 2);
		await openComic(page);
		const cdp = await page.context().newCDPSession(page);
		const box = await shownComicPage(page).boundingBox();
		if (!box) throw new Error("no page");
		for (const [x, y] of [
			[0.02, 0.02],
			[0.98, 0.02],
			[0.02, 0.98],
			[0.98, 0.98],
		]) {
			await openByHold(page, cdp, { x: box.x + box.width * x, y: box.y + box.height * y });
			await expectOnScreen(page);
			for (const row of await menu(page).getByRole("menuitem").all()) {
				const rect = await row.boundingBox();
				expect(rect?.height).toBeGreaterThanOrEqual(44);
				expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
			}
			await page.keyboard.press("Escape");
			await expect(menu(page)).toHaveCount(0);
		}
	});
});

test.describe("with a mouse", () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test("a right click opens the same menu at the pointer; Escape, a click outside and a choice close it", async ({
		page,
	}) => {
		await openComic(page);
		const box = await shownComicPage(page).boundingBox();
		if (!box) throw new Error("no page");
		const at = { x: box.x + box.width / 2, y: box.y + box.height * 0.4 };
		await page.mouse.click(at.x, at.y, { button: "right" });
		const shown = await expectOnScreen(page);
		expect(Math.abs(shown.x - at.x)).toBeLessThan(shown.width);
		expect(Math.abs(shown.y - at.y)).toBeLessThan(24);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(entry(page, "Add note")).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(menu(page)).toHaveCount(0);

		await page.mouse.click(at.x, at.y, { button: "right" });
		await expect(menu(page)).toBeVisible();
		await expectMarkAt(page, at);
		await page.mouse.click(box.x + box.width * 0.95, at.y);
		await expect(menu(page)).toHaveCount(0);
		await expect(mark(page)).toHaveCount(0);
		await expect(shownComicPage(page)).toHaveAttribute("aria-label", "Page 1 of 6");

		await page.mouse.click(at.x, at.y, { button: "right" });
		await expect(menu(page)).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(entry(page, "Add note")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(menu(page)).toHaveCount(0);
		await expect(editor(page)).toBeFocused();
	});

	test("a right click elsewhere moves the open menu and its mark; one beside the page closes it", async ({
		page,
	}) => {
		await openComic(page);
		const box = await shownComicPage(page).boundingBox();
		if (!box) throw new Error("no page");
		const on = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
		await page.mouse.click(on(0.5, 0.4).x, on(0.5, 0.4).y, { button: "right" });
		for (const at of [on(0.2, 0.7), on(0.8, 0.2), on(0.3, 0.5)]) {
			await page.mouse.click(at.x, at.y, { button: "right" });
			await expectMarkAt(page, at);
			const shown = await expectOnScreen(page);
			expect(Math.abs(shown.y - at.y)).toBeLessThan(24);
		}
		await entry(page, "Add note").click();
		await expect(editor(page)).toBeFocused();
		const paper = await editor(page).boundingBox();
		expect(Math.abs((paper?.y ?? 0) + (paper?.height ?? 0) / 2 - on(0.3, 0.5).y)).toBeLessThan(60);
		await page.getByRole("button", { name: "Done", exact: true }).click();
		await expect(editor(page)).toHaveCount(0);

		await page.mouse.click(on(0.5, 0.4).x, on(0.5, 0.4).y, { button: "right" });
		await expect(mark(page)).toBeVisible();
		await page.keyboard.press("PageDown");
		await page.keyboard.press("ArrowRight");
		await page.waitForTimeout(300);
		await expect(shownComicPage(page), "no key turns under it").toHaveAttribute(
			"aria-label",
			"Page 1 of 6",
		);
		await page.keyboard.press("Control+=");
		await expect
			.poll(async () => (await shownComicPage(page).boundingBox())?.width ?? 0)
			.toBeGreaterThan(box.width * 1.1);
		await expect(mark(page)).toBeVisible();
		await page.keyboard.press("Control+0");
		await page.mouse.click(box.x - 40, on(0.5, 0.4).y, { button: "right" });
		await expect(menu(page)).toHaveCount(0);
		await expect(mark(page)).toHaveCount(0);
	});
});
