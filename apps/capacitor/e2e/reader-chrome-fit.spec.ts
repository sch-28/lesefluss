import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openPages } from "./helpers/pdf-pages";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { emulateTextZoom } from "./helpers/text-zoom";
import { reader } from "./page-objects/reader";

const TITLE = "Morning Harbour";
const words = (tag: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

async function openOnNewReader(page: Page) {
	await resetStorage(page);
	const buffer = await buildEpubBuffer({
		title: TITLE,
		chapters: [
			{ id: "c1", href: "c1.xhtml", title: "One", body: `<p>${words("alpha", 1500)}</p>` },
			{ id: "c2", href: "c2.xhtml", title: "Two", body: `<p>${words("omega", 1500)}</p>` },
		],
	});
	await importEpubViaFilePicker(page, { buffer, fileName: "harbour.epub", title: TITLE });
	await openBookFromLibrary(page, TITLE);
	await expect(page.locator("[data-testid=reader-text][data-layout]")).toBeVisible();
}

for (const width of [360, 390]) {
	test.describe(`${width} px at 200 % text`, () => {
		test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
		test.beforeEach(async ({ page }) => emulateTextZoom(page, 2));

		test("the header hides a title it has no room for, and the More sheet names the book (LESE-242)", async ({
			page,
		}) => {
			await openOnNewReader(page);
			const heading = page.getByRole("heading", { level: 1, name: TITLE });
			await expect(heading, "screen readers still get the title").toHaveCount(1);
			await expect(heading).toHaveClass(/\bsr-only\b/);
			await page.getByRole("button", { name: "More actions" }).tap();
			await expect(page.getByRole("dialog").getByText(TITLE, { exact: true })).toBeVisible();
		});
	});
}

test.describe("a low window on a phone", () => {
	test.use({ viewport: { width: 390, height: 480 }, hasTouch: true, isMobile: true });

	test("a finger scrolls the ⋯ sheet to its last row (LESE-440.5)", async ({ page }) => {
		await openOnNewReader(page);
		await page.getByRole("button", { name: "More actions" }).tap();
		const sheet = page.getByRole("dialog");
		const last = sheet.getByRole("button", { name: "Manage book…" });
		// A trial tap waits until the sheet has stopped moving.
		await sheet.getByRole("button").first().tap({ trial: true });
		await expect(last).not.toBeInViewport();
		const cdp = await page.context().newCDPSession(page);
		const at = (y: number) => [{ x: 195, y }];
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(440) });
		for (let y = 420; y >= 140; y -= 20)
			await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(y) });
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		await expect(last).toBeInViewport({ ratio: 1 });
	});
});

/** The visible header buttons from left to right, with what does not fit. */
const headerRow = (page: Page) =>
	page.locator("header").evaluate((header) => {
		const buttons = [...header.querySelectorAll("button")].filter((button) => button.offsetWidth);
		const boxes = buttons.map((button) => button.getBoundingClientRect());
		return {
			icons: buttons.flatMap(({ dataset }) => dataset.readerAction ?? []),
			small: boxes.filter(({ width, height }) => Math.min(width, height) < 43.5).length,
			overlaps: boxes.filter((box, i) => i > 0 && box.left < boxes[i - 1].right - 0.6).length,
			isInside: boxes.every(({ left, right }) => left >= 0 && right <= innerWidth + 0.5),
			isScrolled: header.scrollWidth > header.clientWidth,
		};
	});

for (const zoom of [1, 1.5]) {
	test.describe(`the header row at ${zoom * 100} % text`, () => {
		test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true });
		test.beforeEach(async ({ page }) => {
			await page.addInitScript(() => {
				(window as { __lesefluss_e2e_fakeAmbience?: boolean }).__lesefluss_e2e_fakeAmbience = true;
			});
			await emulateTextZoom(page, zoom);
		});

		const books = {
			"a text book": openOnNewReader,
			"PDF pages": (page: Page) => openPages(page, { cropMargins: false }),
		};
		for (const [name, open] of Object.entries(books))
			test(`${name} fits at every width, with ambient sound off and on (LESE-440 ac-2)`, async ({
				page,
			}) => {
				await open(page);
				const expectFits = async (isSoundOn: boolean) => {
					for (const width of [320, 360, 390, 448, 600, 1280]) {
						await page.setViewportSize({ width, height: 800 });
						const at = `${width} px, sound ${isSoundOn ? "on" : "off"}`;
						await expect
							.poll(() => headerRow(page), at)
							.toMatchObject({ small: 0, overlaps: 0, isInside: true, isScrolled: false });
						const { icons } = await headerRow(page);
						expect(icons.at(-1), at).toBe("appearance");
						if (isSoundOn) expect(icons[0], at).toBe("ambience");
					}
				};
				await expectFits(false);
				await reader.openAmbience(page);
				await page.locator('[data-sound="rain"]').click();
				await page.keyboard.press("Escape");
				await expect(page.getByRole("dialog")).toHaveCount(0);
				await expectFits(true);
			});
	});
}

/** The pills keep a gap to the row's top border as below them, not touching it (LESE-350). */
async function expectPillsClear(strip: Locator) {
	const gaps = await strip.evaluate((row) => {
		const box = row.getBoundingClientRect();
		const pills = [...row.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
		return {
			count: pills.length,
			above: Math.min(...pills.map((p) => p.top)) - box.top,
			below: box.bottom - Math.max(...pills.map((p) => p.bottom)),
		};
	});
	expect(gaps.count, "the row has pills").toBeGreaterThan(0);
	expect(gaps.above, "a gap above the pills").toBeGreaterThanOrEqual(6);
	expect(gaps.below, "at least as much below").toBeGreaterThanOrEqual(6);
}

for (const { spacing, step } of [
	{ spacing: "Compact", step: "Decrease text size" },
	{ spacing: "Airy", step: "Increase text size" },
])
	test(`the browse row in the page layout lies over the bottom bar and moves no line, ${spacing} at the ${step.startsWith("Dec") ? "smallest" : "largest"} size (LESE-277)`, async ({
		page,
	}) => {
		await openOnNewReader(page);
		await page.getByRole("button", { name: "Appearance", exact: true }).click();
		const popover = page.locator(".appearance-popover-content");
		await popover.getByRole("radio", { name: spacing, exact: true }).click();
		const stepper = popover.getByRole("button", { name: step, exact: true });
		// A dispatched click waits on no actionability check, which timed out on a loaded machine.
		for (let i = 0; i < 20 && (await stepper.getAttribute("aria-disabled")) !== "true"; i++)
			await stepper.dispatchEvent("click");
		await expect(stepper).toHaveAttribute("aria-disabled", "true");
		await page.keyboard.press("Escape");
		// On a wide window the switch sits in Aa's Layout view (LESE-296).
		await reader.setPaginationStyle(page, "page");
		const view = page.locator("[data-testid=reader-text][data-layout=page] [tabindex]").first();
		await expect(view).toBeVisible();
		await reader.waitPositionQuiet(page, 1000);

		const layout = () =>
			view.evaluate((el) => {
				const box = el.getBoundingClientRect();
				const range = document.createRange();
				let firstLine = Number.POSITIVE_INFINITY;
				let lastLineBottom = Number.NEGATIVE_INFINITY;
				const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					range.selectNodeContents(node);
					for (const r of range.getClientRects())
						if (r.right > box.left && r.left < box.right && r.width > 0 && r.bottom > box.top) {
							firstLine = Math.min(firstLine, r.top);
							if (r.top < box.bottom) lastLineBottom = Math.max(lastLineBottom, r.bottom);
						}
				}
				return {
					box: [box.left, box.top, box.width, box.height],
					columns: getComputedStyle(el.firstElementChild ?? el).columnWidth,
					firstLine,
					lastLineBottom,
				};
			});

		// A scrub jump is the reader's way into browse.
		await reader.showProgressBar(page);
		const shown = await layout();
		// The track, not the whole bar: a wide window drags only on the band's centre (LESE-296).
		const track = page
			.getByTestId("reader-scrub-bar")
			.getByRole("slider", { name: "Reading progress" });
		const barBox = await track.boundingBox();
		if (!barBox) throw new Error("no scrub track");
		const y = barBox.y + barBox.height / 2;
		await page.mouse.move(barBox.x + barBox.width * 0.2, y);
		await page.mouse.down();
		await page.mouse.move(barBox.x + barBox.width * 0.5, y, { steps: 8 });
		await page.mouse.up();
		const strip = reader.browseBar(page);
		await expect(strip).toBeVisible();
		await reader.waitPositionQuiet(page, 400);
		const browsing = await layout();
		expect(
			[browsing.box, browsing.columns],
			"the row lays the page out again nowhere (LESE-338)",
		).toEqual([shown.box, shown.columns]);

		const stripBox = await strip.boundingBox();
		const trackBox = await page.getByTestId("reader-scrub-bar").boundingBox();
		if (!stripBox || !trackBox) throw new Error("no strip or bar box");
		expect(
			Math.abs(stripBox.y + stripBox.height - (trackBox.y + trackBox.height)),
			"the row lies over the bar (LESE-338)",
		).toBeLessThanOrEqual(1);
		expect(stripBox.y, "the row covers no line of the page").toBeGreaterThanOrEqual(
			browsing.lastLineBottom,
		);
		await expectPillsClear(strip);

		await reader.readFromHere(page);
		await expect(strip).toBeHidden();
		await reader.waitPositionQuiet(page, 400);
		const after = await layout();
		expect(
			[after.box, after.columns, after.firstLine],
			"hiding the strip moves no line and keeps the page box",
		).toEqual([browsing.box, browsing.columns, browsing.firstLine]);
	});

test.describe("the progress bar at rest on a phone (LESE-245)", () => {
	test.use({ viewport: { width: 390, height: 800 } });
	const bar = (page: Page) => page.getByTestId("reader-scrub-bar");
	const resting = /reader-progress-bar--resting/;
	const textView = (page: Page) =>
		page.locator("[data-testid=reader-text][data-layout] [tabindex]").first();
	const textFlow = (page: Page) =>
		textView(page).evaluate((el) => {
			const word = el.querySelector("span[data-word], [data-word]") ?? el;
			const box = el.getBoundingClientRect();
			return [box.height, word.getBoundingClientRect().top, (el as HTMLElement).scrollTop];
		});

	const labelShown = (page: Page) =>
		bar(page)
			.locator(".reader-progress-label")
			.evaluate((el) => el.getBoundingClientRect().height > 1);
	/** The text view's bottom and the bar's top: at rest the text runs down to the line (LESE-247). */
	const textToBar = async (page: Page) => {
		const [text, line] = [await textView(page).boundingBox(), await bar(page).boundingBox()];
		if (!text || !line) throw new Error("no reader view or bar");
		return { gap: line.y - (text.y + text.height), barHeight: line.height };
	};

	test("scroll: a tap on blank space shows the bar and a scroll hides it, and the text never moves", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await expect(bar(page)).toHaveClass(resting);
		expect(await labelShown(page)).toBe(false);
		expect(await textToBar(page), "the text runs down to the thin line").toEqual({
			gap: 0,
			barHeight: 3,
		});
		const flow = await textFlow(page);
		await reader.showProgressBar(page);
		expect(await labelShown(page)).toBe(true);
		expect((await textToBar(page)).gap, "the shown bar lies over the last lines").toBeLessThan(-40);
		expect(await textFlow(page), "the text stays where it was").toEqual(flow);
		const box = await textView(page).boundingBox();
		if (!box) throw new Error("no reader view");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.wheel(0, 300);
		await expect(bar(page)).toHaveClass(resting);
		const slider = bar(page).getByRole("slider", { name: "Reading progress" });
		await textView(page).focus();
		for (let i = 0; i < 30 && !(await slider.evaluate((el) => el === document.activeElement)); i++)
			await page.keyboard.press("Tab");
		await expect
			.poll(() => labelShown(page), {
				message: "a keyboard user reaches the percent and time left",
			})
			.toBe(true);
		await textView(page).focus();
		await expect.poll(() => labelShown(page)).toBe(false);
		await expect(page.getByTestId("toast-card")).toHaveCount(0, { timeout: 15_000 });
		await bar(page).click({ position: { x: 20, y: 1 } });
		await expect(
			bar(page),
			"a tap on the resting strip shows it, never a dead band",
		).not.toHaveClass(resting);
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.wheel(0, 300);
		await expect(bar(page)).toHaveClass(resting);
		expect(
			await textToBar(page),
			"the tap focused the slider, yet a scroll lays it back to the line",
		).toEqual({ gap: 0, barHeight: 3 });
		await bar(page).click({ position: { x: 20, y: 1 } });
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.wheel(0, 300);
		await expect(bar(page)).toHaveClass(resting);
		await page.keyboard.press("ArrowDown");
		expect(
			await textToBar(page),
			"a key after a tap on the line (a page turner) never opens it over the text",
		).toEqual({ gap: 0, barHeight: 3 });
	});

	test("page: the middle third toggles the bar, a side tap turns and hides it, browsing holds the bar open with its row", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await page.getByRole("button", { name: "Appearance", exact: true }).click();
		await page
			.locator(".appearance-popover-content")
			.getByRole("group", { name: "Layout", exact: true })
			.getByRole("radio", { name: "Page", exact: true })
			.click();
		await page.keyboard.press("Escape");
		await expect(page.locator("[data-testid=reader-text][data-layout=page]")).toBeVisible();
		await reader.waitPositionQuiet(page, 1000);
		await expect(bar(page)).toHaveClass(resting);
		const flow = await textFlow(page);
		await reader.showProgressBar(page);
		expect(await textFlow(page), "the page stays as it was").toEqual(flow);
		const box = await textView(page).boundingBox();
		if (!box) throw new Error("no reader view");
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(bar(page)).toHaveClass(resting);
		expect(await textFlow(page), "hiding it moves nothing either").toEqual(flow);
		await reader.showProgressBar(page);
		await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
		await expect(bar(page)).toHaveClass(resting);

		await reader.showProgressBar(page);
		const barBox = await bar(page).boundingBox();
		if (!barBox) throw new Error("no scrub bar");
		const y = barBox.y + barBox.height / 2;
		// The import toast sits over the bar on a phone until it times out.
		await expect(page.getByTestId("toast-card")).toHaveCount(0, { timeout: 15_000 });
		await page.mouse.move(barBox.x + barBox.width * 0.2, y);
		await page.mouse.down();
		await page.mouse.move(barBox.x + barBox.width * 0.5, y, { steps: 8 });
		await page.mouse.up();
		const strip = reader.browseBar(page);
		await expect(strip).toBeVisible();
		await expectPillsClear(strip);
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(bar(page), "browsing holds the bar open (LESE-338)").not.toHaveClass(resting);
		await expect(strip).toBeVisible();
		await page.getByTestId("browse-back").click();
		await expect(strip).toBeHidden();
	});
});

for (const [width, zoom, layout] of [
	[390, 2, "scroll"],
	[390, 2, "page"],
	[1280, 1, "scroll"],
] as const)
	test.describe(`the resting bar at ${width} px, ${zoom * 100} % text, ${layout} (LESE-247)`, () => {
		test.use({ viewport: { width, height: 800 } });
		test.beforeEach(async ({ page }) => emulateTextZoom(page, zoom));

		test("the text runs down to the line and the shown bar covers it without moving it", async ({
			page,
		}) => {
			await openOnNewReader(page);
			if (layout === "page") {
				await page.getByRole("button", { name: "Appearance", exact: true }).click();
				await page
					.locator(".appearance-popover-content")
					.getByRole("group", { name: "Layout", exact: true })
					.getByRole("radio", { name: "Page", exact: true })
					.click();
				await page.keyboard.press("Escape");
				await expect(page.locator("[data-testid=reader-text][data-layout=page]")).toBeVisible();
			}
			await reader.waitPositionQuiet(page, 1000);
			const bar = page.getByTestId("reader-scrub-bar");
			const view = page.locator("[data-testid=reader-text][data-layout] [tabindex]").first();
			const measure = async () => {
				const [text, line] = [await view.boundingBox(), await bar.boundingBox()];
				if (!text || !line) throw new Error("no reader view or bar");
				const [flow, textLine] = await view.evaluate((el) => {
					const p = el.querySelector("p");
					const para = p?.getBoundingClientRect();
					const textLine = p ? Number.parseFloat(getComputedStyle(p).lineHeight) : 0;
					return [[para?.top, para?.left, el.scrollTop], textLine] as const;
				});
				return {
					text: [text.y, text.height],
					lineTop: line.y,
					lineHeight: line.height,
					flow,
					textLine,
				};
			};
			await expect(bar).toHaveClass(/reader-progress-bar--resting/);
			const rest = await measure();
			expect(rest.lineHeight).toBe(3);
			expect(rest.lineTop, "no empty band under the text").toBe(rest.text[0] + rest.text[1]);
			await reader.showProgressBar(page);
			const shown = await measure();
			expect(rest.textLine, "the text has a line height in px").toBeGreaterThan(0);
			// A wide window's bar is one band, lower than a phone's two-line bar (LESE-296).
			expect(shown.lineTop, "the shown bar covers a line of text").toBeLessThanOrEqual(
				rest.lineTop - rest.textLine,
			);
			expect([shown.text, shown.flow], "the bar covers the last lines and moves nothing").toEqual([
				rest.text,
				rest.flow,
			]);
		});
	});
