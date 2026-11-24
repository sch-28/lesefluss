import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { installFakeSpeech, speak, spokenText, utterances } from "./helpers/fake-speech";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { reader } from "./page-objects/reader";

const TITLE = "Listening Harbour";
const sentences = Array.from(
	{ length: 60 },
	(_, i) => `Sentence${i} rolls along the quiet harbour wall tonight.`,
).join(" ");

async function openOnNewReader(page: Page) {
	await installFakeSpeech(page);
	await resetStorage(page);
	const buffer = await buildEpubBuffer({
		title: TITLE,
		chapters: [
			{ id: "c1", href: "c1.xhtml", title: "One", body: `<p>${sentences}</p>` },
			{ id: "c2", href: "c2.xhtml", title: "Two", body: `<p>${sentences}</p>` },
		],
	});
	await importEpubViaFilePicker(page, { buffer, fileName: "listen.epub", title: TITLE });
	await page.evaluate(() => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "1");
	});
	await openBookFromLibrary(page, TITLE);
	await expect(page.locator("[data-testid=labs-reader-text][data-layout]")).toBeVisible();
	await reader.waitPositionQuiet(page);
}

const firstSpokenSentence = async (page: Page) =>
	Number(/Sentence(\d+)/.exec(await spokenText(page))?.[1] ?? Number.NaN);

async function box(locator: Locator) {
	const b = await locator.boundingBox();
	if (!b) throw new Error("not laid out");
	return b;
}

test.describe("the new reader's listen controls (LESE-253)", () => {
	test("skip a sentence each way, the pause saves where the voice is, and they sit clear of the progress bar", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await page.getByRole("button", { name: "Listen", exact: true }).click();
		await expect.poll(() => utterances(page)).toBe(1);
		const controls = page.locator(".read-aloud-controls");
		await expect(controls).toBeVisible();
		for (const at of [0, 1, 2]) {
			await controls.getByRole("button", { name: "Next sentence" }).click();
			await expect.poll(() => firstSpokenSentence(page)).toBe(at);
		}
		const start = 2;
		await speak(page, 3);

		await controls.getByRole("button", { name: "Next sentence" }).click();
		await expect.poll(() => firstSpokenSentence(page)).toBe(start + 1);
		await controls.getByRole("button", { name: "Previous sentence" }).click();
		await expect.poll(() => firstSpokenSentence(page)).toBe(start);
		await speak(page, 2);
		await controls.getByRole("button", { name: "Pause listening" }).click();
		await reader.waitPositionQuiet(page);
		const saved = (await reader.savedRow(page, reader.bookIdFromUrl(page)))?.wordPosition ?? -1;
		const wordsBefore = 1; // the chapter heading "One"
		const sentenceWords = 8;
		expect(
			Math.floor((saved - wordsBefore) / sentenceWords),
			"the pause saves a word of the sentence the voice is in",
		).toBe(start);

		const bar = await box(page.getByTestId("labs-scrub-bar"));
		const row = await box(controls);
		expect(row.y + row.height, "the controls end above the progress bar").toBeLessThanOrEqual(
			bar.y + 1,
		);
	});

	test("open the classic sleep timer and voice sheets", async ({ page }) => {
		await openOnNewReader(page);
		await page.getByRole("button", { name: "Listen", exact: true }).click();
		const controls = page.locator(".read-aloud-controls");
		await controls.getByRole("button", { name: "Sleep timer" }).click();
		const timer = page.getByRole("menu").filter({ hasText: "Stop listening after" });
		await expect(timer.getByRole("menuitem", { name: "End of chapter" })).toBeVisible();
		await timer.getByRole("menuitem", { name: "15 minutes" }).click();
		await expect(controls.getByRole("button", { name: /^Sleep timer, / })).toBeVisible();

		await controls.getByRole("button", { name: "Voice", exact: true }).click();
		await expect(
			page
				.getByRole("dialog", { name: "Voice · English" })
				.getByRole("button", { name: "Speech engine default", exact: true }),
		).toBeVisible();
	});
});
