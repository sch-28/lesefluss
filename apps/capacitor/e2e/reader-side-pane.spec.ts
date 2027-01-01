import { expect, type Page, test } from "@playwright/test";
import { BIG_BOOK_TITLE, bigBookFixture } from "./helpers/big-book";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/** Contents and annotations beside the text (LESE-225): no change of the pane moves or saves the reading position. */

const pane = (page: Page) => page.getByTestId("reader-pane");
const contents = (page: Page) =>
	page.locator("header").getByRole("button", { name: "Contents and annotations", exact: true });

function twoChapters() {
	const book = bigBookFixture({ paragraphCount: 60 });
	const body = `<h1>2</h1>${"<p>The second chapter begins with enough words to fill a line or two of the page.</p>".repeat(30)}`;
	return {
		...book,
		chapters: [...book.chapters, { id: "c2", href: "c2.htm", body }],
		navPoints: [...(book.navPoints ?? []), { label: "2: Second", href: "c2.htm" }],
	};
}

async function open(
	page: Page,
	layout: "scroll" | "page",
	width = 1280,
	book = bigBookFixture({ paragraphCount: 200 }),
) {
	await page.setViewportSize({ width, height: 800 });
	await seedFixture(page, book, "big.epub");
	await openBookFromLibrary(page, BIG_BOOK_TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	if (layout === "page") await reader.setPaginationStyle(page, "page");
	await reader.blurFocusedControl(page);
}

async function keepOpen(page: Page) {
	await contents(page).click();
	await page.getByRole("button", { name: "Keep open" }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(pane(page)).toBeVisible();
}

const textWidth = async (page: Page) =>
	Math.round((await reader.text(page).boundingBox())?.width ?? 0);

async function dragEdge(page: Page, byPx: number) {
	const box = await page.getByTestId("reader-pane-resize").boundingBox();
	if (!box) throw new Error("no resize handle");
	const x = box.x + box.width / 2;
	await page.mouse.move(x, 400);
	await page.mouse.down();
	await page.mouse.move(x + byPx / 2, 400);
	await page.mouse.move(x + byPx, 400);
}

for (const layout of ["scroll", "page"] as const)
	test(`${layout}: opening, resizing and closing the pane keeps the word and saves nothing`, async ({
		page,
	}) => {
		await open(page, layout);
		if (layout === "page") await reader.turnPages(page, 3);
		else await reader.wheel(page, 2400);
		await reader.waitPositionQuiet(page);
		const kept =
			layout === "page"
				? await reader.pageModeFirstVisibleWord(page)
				: await reader.scrollModeTopWord(page);
		expect(kept).toBeGreaterThan(50);
		const isKept = () => expect.poll(() => reader.isWordInView(page, kept)).toBe(true);

		await reader.expectNoSaveDuring(page, async () => {
			await keepOpen(page);
			await expect.poll(() => textWidth(page)).toBe(1280 - 380);
			await isKept();

			await dragEdge(page, -100);
			expect(await textWidth(page), "the text waits for the release").toBe(1280 - 380);
			await page.mouse.up();
			await expect.poll(() => textWidth(page)).toBe(1280 - 480);
			await isKept();

			await page.getByTestId("reader-pane-resize").press("ArrowRight");
			await expect.poll(() => textWidth(page)).toBe(1280 - 460);
			await isKept();

			await page.getByRole("button", { name: "Close pane" }).click();
			await expect(pane(page)).toHaveCount(0);
			await expect.poll(() => textWidth(page)).toBe(1280);
			await isKept();

			await contents(page).click();
			await expect(pane(page)).toBeVisible();
			await isKept();
		});
	});

test("toggling while a scroll still settles saves only a word that was on screen before", async ({
	page,
}) => {
	await open(page, "scroll", 1000);
	// Text width Full: the column narrows with the pane, so the reflow would move the text.
	await reader.openAppearance(page);
	const popover = page.locator(".appearance-popover-content");
	await popover.locator("button[data-appearance-row=layout]").click();
	await popover.getByRole("radio", { name: "Full", exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);
	await keepOpen(page);
	await page.getByRole("button", { name: "Close pane" }).click();
	await reader.blurFocusedControl(page);
	await reader.wheel(page, 3000);
	await reader.waitPositionQuiet(page);

	// Installs the hook the read below needs in one step with the key.
	await reader.scrollModeTopWord(page);
	await reader.wheelUnsettled(page, 700);
	const top = await page.evaluate(
		() =>
			new Promise<number>((resolve) => {
				const at = window.__e2eWords?.topWord() ?? Number.NaN;
				window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC" }));
				resolve(at);
			}),
	);
	await expect(pane(page)).toBeVisible();
	await reader.waitPositionQuiet(page);
	const saved = await reader.lastSavedWord(page);
	// The settle takes the first word whose line stands at least half below the edge: at most a line off.
	expect(Math.abs(saved - top), `saved ${saved}, on top ${top}`).toBeLessThanOrEqual(25);
	await expect.poll(() => reader.isWordInView(page, saved)).toBe(true);
});

test("keys pressed in the pane never turn the page", async ({ page }) => {
	await open(page, "page");
	await keepOpen(page);
	const kept = await reader.pageModeFirstVisibleWord(page);
	await reader.expectNoSaveDuring(page, async () => {
		// A clicked button keeps the focus, and outside the pane its page keys would reach the book.
		await pane(page).getByRole("radio", { name: "Glossary" }).click();
		const add = pane(page).getByRole("button", { name: "Add glossary entry" });
		await add.click();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await add.focus();
		for (const key of ["PageDown", "ArrowRight"]) await page.keyboard.press(key);
		const edge = page.getByTestId("reader-pane-resize");
		for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "PageDown"]) await edge.press(key);
		await expect(pane(page)).toHaveCSS("width", "340px");
	});
	await expect.poll(() => reader.isWordInView(page, kept)).toBe(true);
});

test("a jump leaves the pane open and the keys with the book; a reload brings the pane back", async ({
	page,
}) => {
	await open(page, "page", 1280, twoChapters());
	await keepOpen(page);
	const hasBookKeys = () =>
		expect
			.poll(() =>
				page.evaluate(() => !!document.activeElement?.closest("[data-testid=reader-text]")),
			)
			.toBe(true);
	await pane(page).getByRole("button", { name: "2: Second" }).click();
	await expect(reader.text(page).getByText("The second chapter begins").first()).toBeInViewport();
	await expect(pane(page)).toBeVisible();
	await hasBookKeys();
	await page.keyboard.press("r");
	await expect(
		page.locator("header").getByRole("button", { name: /standard reader/ }),
	).toBeVisible();
	await pane(page).getByRole("button", { name: "1: Start" }).click();
	await expect(reader.text(page).getByText("BIG BOOK")).toBeInViewport();
	await hasBookKeys();

	await page.getByRole("button", { name: /Read here/ }).click();
	await page.getByTestId("reader-pane-resize").press("Home");
	await expect.poll(() => textWidth(page)).toBe(1280 - 560);
	await reader.blurFocusedControl(page);
	await reader.turnPages(page, 3);
	await reader.waitPositionQuiet(page);
	const kept = await reader.pageModeFirstVisibleWord(page);
	await pane(page).getByRole("radio", { name: "Glossary" }).click();

	await page.addInitScript(() => {
		const widths: number[] = [];
		(window as unknown as { __textWidths: number[] }).__textWidths = widths;
		const read = () => {
			const host = document.querySelector("[data-testid=reader-text]");
			const width = Math.round(host?.getBoundingClientRect().width ?? 0);
			if (width && widths.at(-1) !== width) widths.push(width);
			requestAnimationFrame(read);
		};
		requestAnimationFrame(read);
	});
	await page.reload();
	await reader.expectLoaded(page);
	await expect(pane(page).getByRole("radio", { name: "Glossary" })).toBeChecked();
	expect(
		await page.evaluate(() => (window as unknown as { __textWidths: number[] }).__textWidths),
		"the book is laid out once, beside the pane",
	).toEqual([720]);
	expect(kept).toBeGreaterThan(50);
	await expect.poll(() => reader.isWordInView(page, kept)).toBe(true);

	await page.setViewportSize({ width: 800, height: 800 });
	await expect(pane(page)).toHaveCount(0);
	await contents(page).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await expect(page.getByRole("button", { name: "Keep open" })).toHaveCount(0);
});

test("Unpin opens the drawer again", async ({ page }) => {
	await open(page, "scroll");
	await keepOpen(page);
	await page.getByRole("button", { name: "Don't keep open" }).click();
	await expect(pane(page)).toHaveCount(0);
	await expect(page.getByRole("dialog")).toBeVisible();
});
