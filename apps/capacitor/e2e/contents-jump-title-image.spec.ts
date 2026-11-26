import {
	type EpubFixture,
	LANDSCAPE_PNG_BASE64,
} from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, test } from "@playwright/test";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const filler = (n: number) =>
	Array.from(
		{ length: 40 },
		(_, i) => `<p>Chapter ${n} filler paragraph ${i + 1} keeps going.</p>`,
	).join("");

/** Chapters that open on a title image above their own heading, so the reader injects no title. */
function titleImageFixture(): EpubFixture {
	const chapter = (n: number) =>
		`<div><img alt="Opening art ${n}" src="images/art.png"/></div>` +
		`<h2>Heading ${n}</h2>` +
		`<p>Chapter ${n} opens below its art.</p>` +
		filler(n) +
		`<div><img alt="Plate ${n}" src="images/art.png"/></div>` +
		`<p>Chapter ${n} resumes after the plate.</p>` +
		filler(n);
	return {
		title: "Title Image Test",
		images: [{ href: "images/art.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
		chapters: [
			{ id: "c1", href: "c1.htm", body: chapter(1) },
			{ id: "c2", href: "c2.htm", body: chapter(2) },
		],
		navPoints: [
			{ label: "Opening One", href: "c1.htm" },
			{ label: "Opening Two", href: "c2.htm" },
		],
	};
}

test("a Contents jump to a chapter that opens on a title image shows the image at the top", async ({
	page,
}) => {
	const title = await seedFixture(page, titleImageFixture(), "title-image.epub");
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);

	await reader.moveToChapter(page, "Opening Two");
	const art = page.locator('.reader-figure img[alt="Opening art 2"]');
	await expect(art).toBeInViewport({ ratio: 1, timeout: 5000 });
	await expect(page.locator("p", { hasText: "Chapter 2 opens below its art." })).toBeInViewport();
});

test("a search jump to the paragraph after a mid-chapter plate lands on the hit", async ({
	page,
}) => {
	const title = await seedFixture(page, titleImageFixture(), "title-image.epub");
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);

	await reader.openSearch(page);
	const phrase = "Chapter 2 resumes";
	await page.getByPlaceholder("Search in book…").fill(phrase);
	await page.locator("ul li button", { hasText: phrase }).first().click();
	const hit = page.locator("p.reader-paragraph", { hasText: "Chapter 2 resumes after the plate." });
	const plate = page.locator('.reader-figure img[alt="Plate 2"]');
	// The jump first puts the plate's list item at the top and only then aligns the
	// hit's word, so the plate leaving the view is what marks the settled landing.
	await expect(plate).toBeAttached();
	await expect(plate, "the plate above the hit is not what the jump shows").not.toBeInViewport({
		ratio: 1,
		timeout: 5000,
	});
	// The top word, not the paragraph's box: the align lands the first line's text,
	// not its leading, on the top edge, so the box is always cut by a pixel or two.
	const hitStart = await reader.firstWordPositionIn(hit);
	expect(await reader.scrollModeTopWord(page)).toBe(hitStart);
	await expect(hit.locator("span[data-word]").last()).toBeInViewport({ ratio: 1 });
});
