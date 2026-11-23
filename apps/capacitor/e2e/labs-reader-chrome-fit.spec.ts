import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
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
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await openBookFromLibrary(page, TITLE);
	await expect(page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible();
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

for (const timeLeft of [true, false])
	test(`the browse pill in the page layout covers no line and moves none, time remaining ${timeLeft ? "on" : "off"} (LESE-242)`, async ({
		page,
	}) => {
		await openOnNewReader(page);
		if (!timeLeft) {
			await page.goto("/tabs/settings/reader");
			await page.getByRole("switch", { name: "Show time remaining" }).click();
			await expect(page.getByRole("switch", { name: "Show time remaining" })).not.toBeChecked();
			await page.goto("/tabs/library");
			await openBookFromLibrary(page, TITLE);
		}
		await page.getByRole("button", { name: "Appearance", exact: true }).click();
		await page
			.locator(".appearance-popover-content")
			.getByRole("group", { name: "Layout", exact: true })
			.getByRole("radio", { name: "Page", exact: true })
			.click();
		await page.keyboard.press("Escape");
		const view = page
			.locator("[data-testid=labs-reader-text][data-layout=page] [tabindex]")
			.first();
		await expect(view).toBeVisible();
		await reader.waitPositionQuiet(page, 1000);

		const layout = () =>
			view.evaluate((el) => {
				const box = el.getBoundingClientRect();
				const range = document.createRange();
				let lowestLine = 0;
				const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					range.selectNodeContents(node);
					for (const r of range.getClientRects())
						if (r.right > box.left && r.left < box.right && r.width > 0 && r.top < box.bottom)
							lowestLine = Math.max(lowestLine, r.bottom);
				}
				return {
					box: [box.left, box.top, box.width, box.height],
					columns: getComputedStyle(el.firstElementChild ?? el).columnWidth,
					lowestLine,
				};
			});
		const before = await layout();

		// A scrub jump is the new reader's way into browse.
		await reader.showLabsBar(page);
		const bar = page.getByTestId("labs-scrub-bar");
		const barBox = await bar.boundingBox();
		if (!barBox) throw new Error("no scrub bar");
		const y = barBox.y + barBox.height / 2;
		await page.mouse.move(barBox.x + barBox.width * 0.2, y);
		await page.mouse.down();
		await page.mouse.move(barBox.x + barBox.width * 0.5, y, { steps: 8 });
		await page.mouse.up();
		const pill = reader.browseBar(page);
		await expect(pill).toBeVisible();
		await reader.waitPositionQuiet(page, 400);
		const after = await layout();
		expect(
			[after.box, after.columns],
			"the page box keeps its size, so the text flow stays as it was",
		).toEqual([before.box, before.columns]);

		const pillBox = await pill.boundingBox();
		if (!pillBox) throw new Error("no pill box");
		expect(pillBox.y, "the pill starts below the page's last line").toBeGreaterThanOrEqual(
			after.lowestLine,
		);
		const shownBar = await bar.boundingBox();
		if (!shownBar) throw new Error("no scrub bar");
		expect(
			pillBox.y + pillBox.height,
			"the pill stays inside the progress bar",
		).toBeLessThanOrEqual(shownBar.y + shownBar.height);
	});

test.describe("the progress bar at rest on a phone (LESE-245)", () => {
	test.use({ viewport: { width: 390, height: 800 } });
	const bar = (page: Page) => page.getByTestId("labs-scrub-bar");
	const resting = /reader-progress-bar--resting/;
	const textView = (page: Page) =>
		page.locator("[data-testid=labs-reader-text][data-layout] [tabindex]").first();
	const textFlow = (page: Page) =>
		textView(page).evaluate((el) => {
			const word = el.querySelector("span[data-word], [data-word]") ?? el;
			const box = el.getBoundingClientRect();
			return [box.height, word.getBoundingClientRect().top, (el as HTMLElement).scrollTop];
		});

	test("scroll: a tap on blank space shows the bar and a scroll hides it, and the text never moves", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await expect(bar(page)).toHaveClass(resting);
		await expect(bar(page).locator(".reader-progress-label")).toHaveCSS("opacity", "0");
		const barBox = await bar(page).boundingBox();
		const flow = await textFlow(page);
		await reader.showLabsBar(page);
		await expect(bar(page).locator(".reader-progress-label")).toHaveCSS("opacity", "1");
		expect(await bar(page).boundingBox(), "the bar keeps its height").toEqual(barBox);
		expect(await textFlow(page), "the text stays where it was").toEqual(flow);
		const box = await textView(page).boundingBox();
		if (!box) throw new Error("no reader view");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.wheel(0, 300);
		await expect(bar(page)).toHaveClass(resting);
		await bar(page).getByRole("slider", { name: "Reading progress" }).focus();
		await expect(
			bar(page).locator(".reader-progress-label"),
			"a keyboard user reaches the percent and time left",
		).toHaveCSS("opacity", "1");
		await textView(page).focus();
		await expect(bar(page).locator(".reader-progress-label")).toHaveCSS("opacity", "0");
		await expect(page.getByTestId("toast-card")).toHaveCount(0, { timeout: 15_000 });
		await bar(page).click({ position: { x: 20, y: 30 } });
		await expect(
			bar(page),
			"a tap on the resting strip shows it, never a dead band",
		).not.toHaveClass(resting);
	});

	test("page: the middle third toggles the bar, a side tap turns and hides it, the browse pill stays usable at rest", async ({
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
		await expect(page.locator("[data-testid=labs-reader-text][data-layout=page]")).toBeVisible();
		await reader.waitPositionQuiet(page, 1000);
		await expect(bar(page)).toHaveClass(resting);
		const flow = await textFlow(page);
		await reader.showLabsBar(page);
		expect(await textFlow(page), "the page stays as it was").toEqual(flow);
		const box = await textView(page).boundingBox();
		if (!box) throw new Error("no reader view");
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(bar(page)).toHaveClass(resting);
		await reader.showLabsBar(page);
		await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
		await expect(bar(page)).toHaveClass(resting);

		await reader.showLabsBar(page);
		const barBox = await bar(page).boundingBox();
		if (!barBox) throw new Error("no scrub bar");
		const y = barBox.y + barBox.height / 2;
		// The import toast sits over the bar on a phone until it times out.
		await expect(page.getByTestId("toast-card")).toHaveCount(0, { timeout: 15_000 });
		await page.mouse.move(barBox.x + barBox.width * 0.2, y);
		await page.mouse.down();
		await page.mouse.move(barBox.x + barBox.width * 0.5, y, { steps: 8 });
		await page.mouse.up();
		const pill = reader.browseBar(page);
		await expect(pill).toBeVisible();
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(bar(page)).toHaveClass(resting);
		await expect(pill).toBeVisible();
		await page.getByTestId("browse-back").click();
		await expect(pill).toBeHidden();
	});
});
