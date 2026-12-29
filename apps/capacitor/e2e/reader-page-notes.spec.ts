import { expect, type Page, test } from "@playwright/test";
import { editor, marksOf, openPages, shownPage } from "./helpers/pdf-pages";
import { emulateTextZoom } from "./helpers/text-zoom";
import { reader } from "./page-objects/reader";
import { PHONE } from "./position/fixtures";

/** Text notes and strokes by touch on a PDF's page, whole and with its margins cropped (LESE-432). */
test.use({ viewport: PHONE, hasTouch: true });

async function pickTool(page: Page, tool: string) {
	await page.getByTestId("draw-tool").tap();
	await page.getByTestId(`draw-tool-${tool}`).tap();
	await expect(page.getByTestId("draw-tool-sheet")).toHaveCount(0);
}

/** Past the mouse events a tap's touch end is followed by, which is when a note lost its focus. */
const settled = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
	);

/** How far each clipped or zoomed box above the marks was scrolled: focus must never move one. */
const scrolled = (page: Page) =>
	page.evaluate(() => {
		const found: number[] = [];
		let node = document.querySelector("[data-marks-surface]");
		while (node) {
			if (node.scrollLeft || node.scrollTop) found.push(node.scrollLeft, node.scrollTop);
			node = node.parentElement;
		}
		return found;
	});

for (const cropMargins of [false, true]) {
	test(`a tap with the Note tool opens a note that takes typing, left, middle and right (LESE-432.2)${cropMargins ? ", margins cropped" : ""}`, async ({
		page,
	}) => {
		const bookId = await openPages(page, { cropMargins });
		await page.getByTestId("draw-start").tap();
		await pickTool(page, "text");
		const box = await shownPage(page);
		for (const [i, side] of [0.08, 0.5, 0.94].entries()) {
			await page.touchscreen.tap(box.x + box.width * side, box.y + box.height * (0.3 + i * 0.15));
			await settled(page);
			await expect(editor(page), `tapped at ${side}`).toBeFocused();
			await page.keyboard.type(`note ${i}`);
			expect(await scrolled(page)).toEqual([]);
			const paper = await editor(page).boundingBox();
			expect(paper?.x).toBeGreaterThanOrEqual(box.x - 1);
			expect((paper?.x ?? 0) + (paper?.width ?? 0)).toBeLessThanOrEqual(box.x + box.width + 1);
			await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.85);
			await expect(editor(page)).toHaveCount(0);
		}
		await expect
			.poll(async () => (await marksOf(page, bookId)).map((mark) => mark.text).sort())
			.toEqual(["note 0", "note 1", "note 2"]);
	});
}

test("a tap outside an empty note closes it and keeps nothing (LESE-432.2)", async ({ page }) => {
	const bookId = await openPages(page, { cropMargins: false });
	await page.getByTestId("draw-start").tap();
	await pickTool(page, "text");
	const box = await shownPage(page);
	await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.3);
	await settled(page);
	await expect(editor(page)).toBeFocused();
	await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.7);
	await settled(page);
	await expect(editor(page)).toHaveCount(0);
	expect(await marksOf(page, bookId)).toEqual([]);
});

test("a tap that closes the colour popover right after a tool was picked draws nothing (LESE-432.5)", async ({
	page,
}) => {
	const bookId = await openPages(page, { cropMargins: false });
	await page.getByTestId("draw-start").tap();
	const box = await shownPage(page);
	const style = await page.getByTestId("draw-style").boundingBox();
	if (!style) throw new Error("no colour button");
	for (const wait of [100, 200, 300, 400]) {
		await page.getByTestId("draw-tool").tap();
		await page.getByTestId("draw-tool-pen").tap();
		// The sheet still slides out: no wait for it to go.
		await page.waitForTimeout(wait);
		await page.touchscreen.tap(style.x + style.width / 2, style.y + style.height / 2);
		await expect(page.getByTestId("draw-color-pink")).toBeVisible();
		await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.3);
		await expect(page.getByTestId("draw-color-pink")).toHaveCount(0);
		await expect(page.getByTestId("draw-tool-sheet")).toHaveCount(0);
	}
	await settled(page);
	expect(await marksOf(page, bookId)).toEqual([]);
	await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.3);
	await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(1);
});

test("a stroke right after a note at the right edge of a cropped page is kept where it was drawn (LESE-432.4)", async ({
	page,
}) => {
	const bookId = await openPages(page, { cropMargins: true });
	await page.getByTestId("draw-start").tap();
	await pickTool(page, "text");
	const box = await shownPage(page);
	const surface = await page.locator("[data-marks-surface]").boundingBox();
	if (!surface) throw new Error("no marks layer");
	await page.touchscreen.tap(box.x + box.width * 0.96, box.y + box.height * 0.3);
	await settled(page);
	await expect(editor(page)).toBeFocused();
	await page.keyboard.type("edge");
	await pickTool(page, "pen");
	const from = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.6 };
	const to = { x: box.x + box.width * 0.7, y: from.y };
	const cdp = await page.context().newCDPSession(page);
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: typeof from) =>
		cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
	await touch("touchStart", from);
	for (let i = 1; i <= 5; i++)
		await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 5, y: from.y });
	await touch("touchEnd");
	await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(2);
	const pen = (await marksOf(page, bookId)).find((mark) => mark.kind === "pen");
	const { pts } = JSON.parse(pen?.geom ?? "{}") as { pts: number[] };
	const unit = (x: number) => ((x - surface.x) / surface.width) * 10_000;
	expect(Math.abs(pts[0] - unit(from.x))).toBeLessThan(30);
	expect(Math.abs((pts.at(-2) ?? 0) - unit(to.x))).toBeLessThan(30);
	expect(await scrolled(page)).toEqual([]);
});

test("cropped margins that hide a drawing say so and can be shown again (LESE-432.4)", async ({
	page,
}) => {
	const bookId = await openPages(page, { cropMargins: false });
	const hint = page.getByTestId("cropped-drawings-hint");
	await page.getByTestId("draw-start").tap();
	await pickTool(page, "text");
	const box = await shownPage(page);
	await page.touchscreen.tap(box.x + box.width * 0.02, box.y + box.height * 0.3);
	await settled(page);
	await page.keyboard.type("in the margin");
	await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.8);
	await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(1);
	await expect(hint).toHaveCount(0);
	await page.evaluate(
		(id) =>
			window.__lesefluss_e2e_db?.execute(
				`UPDATE books SET page_options = '{"direction":"ltr","coverAlone":true,"cropMargins":true}' WHERE id = '${id}'`,
			),
		bookId,
	);
	await page.reload();
	await expect(hint).toBeVisible({ timeout: 20_000 });
	const free = await hint.boundingBox();
	await page.getByRole("button", { name: "More actions" }).tap();
	await page
		.getByText(/^(Search|Find)/)
		.first()
		.tap();
	const search = page.getByRole("dialog", { name: "Search" });
	await search.getByRole("searchbox").fill("harbour");
	await search
		.getByRole("button", { name: /harbour/ })
		.first()
		.tap();
	await expect(page.getByRole("toolbar", { name: "Search hits" })).toBeVisible();
	expect((await hint.boundingBox())?.y, "search hits leave the hint in place").toBe(free?.y);
	await hint.getByRole("button", { name: "Show margins" }).tap();
	await expect(page.locator("[data-crop-clip]")).toHaveCount(0);
	await expect(hint).toHaveCount(0);
	await expect(page.getByTestId("page-note")).toBeVisible();
});

for (const { width, factor } of [
	{ width: 390, factor: 2 },
	{ width: 360, factor: 2 },
	{ width: 360, factor: 1.5 },
])
	test(`every drawing tool stays on a ${width} px screen at ${factor * 100} % text (LESE-432.5)`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: PHONE.height });
		await emulateTextZoom(page, factor);
		await openPages(page, { cropMargins: false });
		await reader.pickAction(page, "Draw on pages");
		// "Rectangle" is the widest tool name the dock shows.
		await pickTool(page, "rect");
		const buttons = page.getByTestId("draw-dock").getByRole("button");
		await expect(buttons).toHaveCount(7);
		const boxes = await buttons.evaluateAll((all) =>
			all.map((button) => {
				const { left, right, top, width, height } = button.getBoundingClientRect();
				return { left, right, top, width, height };
			}),
		);
		// Previous and Next sit in a row of their own above the tools.
		expect(boxes[0]?.top).toBe(boxes[1]?.top);
		expect(boxes[2]?.top).toBeGreaterThan(boxes[1]?.top ?? 0);
		let from = 0;
		for (const [i, box] of boxes.entries()) {
			if (i === 2) from = 0;
			expect(box.left).toBeGreaterThanOrEqual(from);
			expect(box.right).toBeLessThanOrEqual(width);
			expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
			from = box.right;
		}
	});

test("drawing across pages: turn, undo the earlier page's stroke, recolour a picked one, Done stays (LESE-439)", async ({
	page,
}) => {
	const bookId = await openPages(page, { cropMargins: false, pageCount: 3 });
	const shown = page.getByTestId("reader-pages");
	const drawn = async () =>
		(await marksOf(page, bookId)).map((mark) => `${mark.page} ${mark.color}`).sort();
	const widths = async () => (await marksOf(page, bookId)).map((mark) => mark.width).sort();
	const dot = async () => {
		const box = await shownPage(page);
		await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
	};
	await page.getByTestId("draw-start").tap();
	await expect(page.getByTestId("draw-prev-page")).toBeDisabled();
	await dot();
	await expect.poll(drawn).toEqual(["0 blue"]);
	await page.getByTestId("draw-next-page").tap();
	await expect(shown).toHaveAttribute("data-page", "2");
	await dot();
	await expect.poll(drawn).toEqual(["0 blue", "1 blue"]);
	await pickTool(page, "select");
	await dot();
	await page.getByRole("button", { name: /^Colour and width/ }).tap();
	await page.getByTestId("draw-color-red").tap();
	await page.getByTestId("draw-width-thick").tap();
	await expect.poll(drawn).toEqual(["0 blue", "1 red"]);
	await expect.poll(widths).toEqual(["medium", "thick"]);
	// With the colour popover still open: the first press undoes and does not only close it.
	const undo = page.getByTestId("draw-undo");
	await undo.tap();
	await expect(page.getByTestId("draw-width-thick")).toHaveCount(0);
	await expect.poll(widths).toEqual(["medium", "medium"]);
	await expect.poll(drawn).toEqual(["0 blue", "1 red"]);
	await undo.tap();
	await expect.poll(drawn).toEqual(["0 blue", "1 blue"]);
	await undo.tap();
	await expect.poll(drawn).toEqual(["0 blue"]);
	await expect(page.getByText("Undone on page")).toHaveCount(0);
	await undo.tap();
	await expect.poll(drawn).toEqual([]);
	await expect(page.getByText("Undone on page 1")).toBeVisible();
	await page.getByTestId("draw-next-page").tap();
	await expect(page.getByTestId("draw-next-page")).toBeDisabled();
	await page.getByRole("button", { name: "Done", exact: true }).tap();
	await expect(shown).toHaveAttribute("data-page", "3");
	await page.reload();
	await expect(shown).toHaveAttribute("data-page", "3", { timeout: 20_000 });
});

test("while drawing the page turns stay in reach, and a phone's tools leave the page's foot free (LESE-439)", async ({
	page,
}) => {
	await openPages(page, { cropMargins: false, pageCount: 3 });
	await page.getByTestId("draw-start").tap();
	for (const [width, height] of [
		[1262, 606],
		[800, 360],
	]) {
		await page.setViewportSize({ width, height });
		await expect(page.getByTestId("draw-rail")).toBeVisible();
		for (const turn of ["draw-prev-page", "draw-next-page"])
			await expect(page.getByTestId(turn)).toBeInViewport({ ratio: 1 });
	}
	await expect(page.getByTestId("draw-rail-page")).toHaveText("1");
	await page.getByTestId("draw-next-page").tap();
	await expect(page.getByTestId("draw-rail-page")).toHaveText("2");
	const rail = page.getByTestId("draw-rail").getByRole("button");
	for (const button of await rail.all()) await expect(button).toBeInViewport({ ratio: 1 });
	await page.getByTestId("draw-tool").tap();
	for (const tool of [
		"select",
		"pen",
		"highlighter",
		"eraser",
		"rect",
		"ellipse",
		"arrow",
		"text",
	]) {
		await page.getByTestId(`draw-tool-${tool}`).scrollIntoViewIfNeeded();
		await expect(page.getByTestId(`draw-tool-${tool}`)).toBeInViewport({ ratio: 1 });
	}
	await page.getByTestId("draw-tool-rect").tap();
	await expect(page.getByTestId("draw-tool")).toHaveAccessibleName(/Rectangle/);
	const tools = page.getByTestId("draw-rail").locator("> div").first();
	const isScrolling = () => tools.evaluate((el) => el.scrollHeight > el.clientHeight);
	await page.setViewportSize({ width: 1262, height: 606 });
	expect(await isScrolling(), "every tool shows on a low laptop window").toBe(false);
	await page.setViewportSize({ width: 360, height: 640 });
	const dock = page.getByTestId("draw-dock");
	await expect(dock).toBeVisible();
	await expect
		.poll(async () => {
			const foot = await shownPage(page);
			return ((await dock.boundingBox())?.y ?? 0) - (foot.y + foot.height);
		})
		.toBeGreaterThanOrEqual(7);
});

test("on a phone on its side at 22 px text every drawing tool shows whole (LESE-441)", async ({
	page,
}) => {
	await emulateTextZoom(page, 22 / 16);
	await openPages(page, { cropMargins: false, pageCount: 3 });
	await page.getByTestId("draw-start").tap();
	await page.setViewportSize({ width: 800, height: 360 });
	const rail = page.getByTestId("draw-rail");
	await expect(rail.getByTestId("draw-style")).toBeVisible();
	for (const id of ["draw-tool", "draw-style", "draw-prev-page", "draw-next-page"]) {
		const button = rail.getByTestId(id);
		await expect(button).toBeInViewport({ ratio: 1 });
		const box = await button.boundingBox();
		expect([box?.width, box?.height], `${id} is a touch target`).toEqual([44, 44]);
	}
	const tools = rail.locator("> div").first();
	expect(await tools.evaluate((el) => el.scrollHeight - el.clientHeight), "none scrolls").toBe(0);
});

for (const { width, height, factor, what } of [
	{ width: 1280, height: 620, factor: 22 / 16, what: "a low laptop window at 22 px text" },
	{ width: 800, height: 360, factor: 2, what: "a phone on its side at 200 % text" },
])
	test(`on ${what} the rail shows every button and the tool sheet scrolls to its hint (LESE-442)`, async ({
		page,
	}) => {
		await emulateTextZoom(page, factor);
		await page.setViewportSize({ width, height });
		await openPages(page, { cropMargins: false, pageCount: 3 });
		await page.getByTestId("draw-start").tap();
		const rail = page.getByTestId("draw-rail");
		for (const id of ["draw-tool", "draw-style", "draw-prev-page", "draw-next-page"])
			await expect(rail.getByTestId(id)).toBeInViewport({ ratio: 1 });
		const tools = rail.locator("> div").first();
		expect(await tools.evaluate((el) => el.scrollHeight - el.clientHeight), "none scrolls").toBe(0);

		await rail.getByTestId("draw-tool").tap();
		const sheet = page.getByTestId("draw-tool-sheet");
		const hint = sheet.getByText(/^Marker draws/);
		await hint.evaluate((el) => el.scrollIntoView({ block: "end" }));
		await expect(hint).toBeInViewport({ ratio: 1 });
		expect(await sheet.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
	});

test("the rail lists every tool again once the window is tall enough at large text (LESE-442)", async ({
	page,
}) => {
	await emulateTextZoom(page, 22 / 16);
	await page.setViewportSize({ width: 1280, height: 620 });
	await openPages(page, { cropMargins: false, pageCount: 3 });
	await page.getByTestId("draw-start").tap();
	const rail = page.getByTestId("draw-rail");
	await expect(rail.getByTestId("draw-tool")).toBeVisible();
	await page.setViewportSize({ width: 1280, height: 1000 });
	await expect(rail.getByRole("button", { name: "Marker" })).toBeInViewport({ ratio: 1 });
	await expect(rail.getByTestId("draw-tool")).toHaveCount(0);
});

test("the rail still shows every tool on a low laptop window deep in a two-page book (LESE-439)", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1262, height: 606 });
	const id = await openPages(page, { cropMargins: false, pageCount: 30 });
	await page.evaluate((id) => localStorage.setItem(`lesefluss:page-layout:${id}`, "double"), id);
	await page.goto(`/tabs/reader/${id}`);
	await page.getByTestId("draw-start").tap();
	const shown = page.getByTestId("draw-rail-page");
	for (const pair of ["2–3", "4–5", "6–7", "8–9", "10–11"]) {
		await page.getByTestId("draw-next-page").tap();
		await expect(shown).toHaveText(pair);
	}
	const tools = page.getByTestId("draw-rail").locator("> div").first();
	expect(await tools.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
});

test("the Drawings list deletes a page's drawings with Undo, and from the text it opens their page (LESE-439)", async ({
	page,
}) => {
	const bookId = await openPages(page, { cropMargins: false, pageCount: 3 });
	const shown = page.getByTestId("reader-pages");
	const live = async () => (await marksOf(page, bookId)).map((mark) => `${mark.page} ${mark.kind}`);
	const openList = async () => {
		await reader.openContents(page);
		await page.getByRole("radio", { name: /^Drawings/ }).tap();
	};
	const row = page.getByTestId("drawings-page");
	await page.getByTestId("draw-start").tap();
	await page.getByTestId("draw-next-page").tap();
	await page.getByTestId("draw-next-page").tap();
	const box = await shownPage(page);
	await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
	await expect.poll(live).toEqual(["2 pen"]);
	await page.getByRole("button", { name: "Done", exact: true }).tap();

	await openList();
	await expect(row).toContainText("1 drawing");
	await page.getByRole("button", { name: "Delete 1 drawing on page 3" }).tap();
	await expect(row).toHaveCount(0);
	await expect.poll(live).toEqual([]);
	const tab = page.getByRole("radio", { name: /^Drawings/ });
	await expect(tab, "the list stays while Undo is offered (LESE-442)").toBeChecked();
	await expect(page.getByText("No drawings yet.")).toBeVisible();
	await page.getByRole("button", { name: "Undo" }).tap();
	await expect.poll(live).toEqual(["2 pen"]);
	await expect(row).toHaveCount(1);
	await expect(tab).toBeChecked();

	await page.evaluate(
		(id) => localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view: "text" })),
		bookId,
	);
	await page.goto(`/tabs/reader/${bookId}`);
	await expect(page.getByTestId("reader-text")).toBeVisible({ timeout: 20_000 });
	await expect(shown).toHaveCount(0);
	await openList();
	await row.tap();
	await expect(shown).toHaveAttribute("data-page", "3", { timeout: 20_000 });
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a drawing that cannot be stored says so, and Try again keeps it (LESE-439)", async ({
	page,
}) => {
	const bookId = await openPages(page, { cropMargins: false });
	const sql = (statement: string) =>
		page.evaluate((text) => window.__lesefluss_e2e_db?.execute(text), statement);
	await sql(
		"CREATE TRIGGER refuse BEFORE INSERT ON page_marks BEGIN SELECT RAISE(ABORT, 'full'); END",
	);
	await page.getByTestId("draw-start").tap();
	const box = await shownPage(page);
	await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
	await expect(page.getByText("Couldn't save your drawing.")).toBeVisible();
	await sql("DROP TRIGGER refuse");
	await page.getByRole("button", { name: "Try again" }).tap();
	await expect.poll(async () => (await marksOf(page, bookId)).length).toBe(1);
});
