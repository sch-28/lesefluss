import {
	type EpubFixture,
	PORTRAIT_PNG_BASE64,
} from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const CHAPTERS = 6;
const TARGET = 5;

/** Chapters that open on a title image, long enough that a far jump mounts its chapter alone. */
function titleImageBook(): EpubFixture {
	const chapter = (n: number) =>
		`<p><img alt="Opening art ${n}" src="images/art.png"/></p>` +
		`<p>Chapter ${n} opens below its art.</p>` +
		Array.from(
			{ length: 60 },
			(_, i) => `<p>Chapter ${n} paragraph ${i + 1} keeps the evening going a while longer.</p>`,
		).join("");
	const chapters = Array.from({ length: CHAPTERS }, (_, i) => ({
		id: `c${i + 1}`,
		href: `c${i + 1}.xhtml`,
		body: chapter(i + 1),
	}));
	return {
		title: "Browse Row Landing",
		images: [{ href: "images/art.png", base64: PORTRAIT_PNG_BASE64, mediaType: "image/png" }],
		chapters,
		navPoints: chapters.map((c, i) => ({ label: `Part ${i + 1}`, href: c.href })),
	};
}

/** The opening image's top below the browse row's bottom, in px; negative while the row covers it. */
const artBelowRow = (page: Page) =>
	page.evaluate((alt) => {
		const art = document.querySelector(`.lf-scroll img[alt="${alt}"]`);
		const row = document.querySelector("[data-browse-strip]");
		if (!art || !row) return null;
		return art.getBoundingClientRect().top - row.getBoundingClientRect().bottom;
	}, `Opening art ${TARGET}`);

for (const size of [
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
]) {
	test(`at ${size.width} px, a Contents jump in Scroll lands the chapter's opening just below the browse row and saves the jump target`, async ({
		page,
	}) => {
		await page.setViewportSize(size);
		const title = await seedFixture(page, titleImageBook(), "browse-row-landing.epub");
		await openBookFromLibrary(page, title);
		await reader.waitOpenSettled(page);

		await reader.tocJumpToChapter(page, `Part ${TARGET}`);
		await expect(reader.browseBar(page)).toBeVisible();
		await reader.waitPastJumpGuard(page);
		const below = await artBelowRow(page);
		expect(below, "the opening is on screen").not.toBeNull();
		expect(below, "nothing of the opening lies under the row").toBeGreaterThanOrEqual(-1);
		expect(below, "the opening sits just below the row").toBeLessThan(6);

		const artTop = () =>
			page
				.locator(`.lf-scroll img[alt="Opening art ${TARGET}"]`)
				.evaluate((el) => el.getBoundingClientRect().top);
		const landed = await artTop();
		const savesBefore = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);
		const committed = await reader.commitReadFromHere(page);
		await expect(reader.browseBar(page)).toBeHidden();
		const opening = reader.text(page).locator("p", { hasText: `Chapter ${TARGET} opens` });
		expect(committed, "the jump target is what is saved").toBe(
			await reader.firstWordPositionIn(opening),
		);
		await reader.waitPastJumpGuard(page);
		expect(await artTop(), "nothing jumps when the row goes").toBeCloseTo(landed, 0);
		const saves = await page.evaluate(
			(from) =>
				(window.__lesefluss_e2e_saveLog ?? [])
					.slice(from)
					.map(({ word, source }) => ({ word, source })),
			savesBefore,
		);
		expect(saves, "Read here is the one save").toEqual([{ word: committed, source: "browse" }]);
	});
}
