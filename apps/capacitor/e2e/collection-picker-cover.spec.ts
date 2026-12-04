import { expect, test } from "@playwright/test";
import { webtoon } from "./helpers/page-book-fixtures";
import { importAndOpen } from "./helpers/page-view-perf";

test("a webtoon's tall cover keeps the new-collection picker's grid aspect (LESE-350)", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.setViewportSize({ width: 1400, height: 900 });
	const fixture = webtoon();
	await importAndOpen(page, fixture, true);
	await page.goto("/tabs/library/collections/new");
	const pick = page.getByRole("button", { name: new RegExp(`^${fixture.title}`) });
	// A cover not yet loaded has no size to stretch the frame with.
	await expect
		.poll(() =>
			pick
				.locator("img")
				.evaluate(
					(img: HTMLImageElement) => img.complete && img.naturalHeight > img.naturalWidth * 2,
				),
		)
		.toBe(true);
	const box = await pick.locator("img").evaluate((img) => {
		const frame = img.closest("button")?.firstElementChild?.getBoundingClientRect();
		return frame ? frame.height / frame.width : 0;
	});
	expect(box).toBeCloseTo(1.5, 1);
});
