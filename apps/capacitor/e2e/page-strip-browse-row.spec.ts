import { expect, type Page, test } from "@playwright/test";
import { webtoon } from "./helpers/page-book-fixtures";
import { importAndOpen, timeFirstPage } from "./helpers/page-view-perf";
import { reader } from "./page-objects/reader";

/** The page's top below the browse row's bottom, in px; negative while the row covers it. */
const pageBelowRow = (page: Page, label: string) =>
	page.evaluate((label) => {
		const shown = document.querySelector(`[data-testid="page-view-page"][aria-label="${label}"]`);
		const row = document.querySelector("[data-browse-strip]");
		if (!shown || !row) return null;
		return shown.getBoundingClientRect().top - row.getBoundingClientRect().bottom;
	}, label);

for (const size of [
	{ width: 360, height: 780 },
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
]) {
	test(`at ${size.width} px, End in a comic's Scroll lands the last page below the browse row, whose label fits (LESE-350)`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize(size);
		await page.emulateMedia({ reducedMotion: "reduce" });
		const fixture = webtoon();
		const { bookId } = await importAndOpen(page, fixture, true);
		await timeFirstPage(page, bookId, fixture.pages, "scroll");
		// From 600 px the header spans the window, as the text reader's does.
		const headerRow = await page
			.getByRole("button", { name: "Back", exact: true })
			.evaluate((back) => back.parentElement?.getBoundingClientRect().width ?? 0);
		if (size.width >= 600) expect(headerRow).toBe(size.width);

		await page.getByTestId("reader-strip").click();
		await page.keyboard.press("End");
		await expect(reader.browseBar(page)).toBeVisible();
		const last = `Page ${fixture.pages} of ${fixture.pages}`;
		// Nothing of the page lies under the row, and it sits just below it.
		await expect
			.poll(async () => {
				const below = await pageBelowRow(page, last);
				return below !== null && below >= -1 && below < 6;
			})
			.toBe(true);

		// "Page 1 of 80" is the shortest a saved page gets: the label keeps room for a longer one.
		const room = await reader.browseBar(page).evaluate((row) => {
			const label = row.querySelector<HTMLElement>(".reader-browse-strip-label");
			const parts = [...(label?.children ?? [])].filter((el) => el.checkVisibility());
			const used = parts.reduce((sum, el) => sum + el.scrollWidth, 8 * (parts.length - 1));
			return (label?.clientWidth ?? 0) - used;
		});
		expect(room, "the label is not cut, with room for a longer saved page").toBeGreaterThanOrEqual(
			24,
		);

		// D2: a phone keeps the words Earlier/Later where they fit beside "Page N". The row only
		// holds steps after a jump, so a copy of it with steps is styled by the same sheet.
		const steps = await reader.browseBar(page).evaluate((row) => {
			const copy = row.cloneNode(true) as HTMLElement;
			copy
				.querySelector("[data-testid=browse-back]")
				?.insertAdjacentHTML(
					"beforebegin",
					'<button class="reader-browse-strip-step"><span><svg></svg><span class="reader-browse-strip-step-label">Earlier</span></span></button>',
				);
			row.after(copy);
			const label = copy.querySelector<HTMLElement>(".reader-browse-strip-step-label");
			const result = {
				word: label?.checkVisibility() ?? false,
				overflow: copy.scrollWidth - copy.clientWidth,
				labelCut: [...copy.querySelectorAll<HTMLElement>(".reader-browse-strip-label > *")]
					.filter((el) => el.checkVisibility())
					.some((el) => el.scrollWidth > el.clientWidth + 0.5),
			};
			copy.remove();
			return result;
		});
		expect(steps.word, "Earlier keeps its word on a phone from 390 px").toBe(size.width >= 390);
		expect(steps.overflow).toBeLessThanOrEqual(0);
		expect(steps.labelCut, "Browsing still fits beside the steps").toBe(false);
	});
}
