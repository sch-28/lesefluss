import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { installFakeSpeech, speak, spokenText, utterances } from "./helpers/fake-speech";
import { importEpubViaFilePicker, openBookFromLibrary, resetStorage } from "./helpers/seed";
import { emulateTextZoom } from "./helpers/text-zoom";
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
	await openBookFromLibrary(page, TITLE);
	await expect(page.locator("[data-testid=reader-text][data-layout]")).toBeVisible();
	await reader.waitPositionQuiet(page);
}

const firstSpokenSentence = async (page: Page) =>
	Number(/Sentence(\d+)/.exec(await spokenText(page))?.[1] ?? Number.NaN);

async function box(locator: Locator) {
	const b = await locator.boundingBox();
	if (!b) throw new Error("not laid out");
	return b;
}

test.describe("the reader's listen controls (LESE-253)", () => {
	test("skip a sentence each way, the pause saves where the voice is, and they sit clear of the progress bar", async ({
		page,
	}) => {
		await openOnNewReader(page);
		await page.getByRole("button", { name: "Listen", exact: true }).click();
		await expect.poll(() => utterances(page)).toBe(1);
		const controls = page.locator(".read-aloud-controls");
		await expect(controls).toBeVisible();
		// The chapter title comes from the contents, not the text: the voice starts at Sentence0.
		await expect.poll(() => firstSpokenSentence(page)).toBe(0);
		for (const at of [1, 2]) {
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
		const sentenceWords = 8;
		expect(
			Math.floor(saved / sentenceWords),
			"the pause saves a word of the sentence the voice is in",
		).toBe(start);

		const bar = await box(page.getByTestId("reader-scrub-bar"));
		const row = await box(controls);
		expect(row.y + row.height, "the controls end above the progress bar").toBeLessThanOrEqual(
			bar.y + 1,
		);
	});

	test("open the sleep timer and voice sheets", async ({ page }) => {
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

	test("the dock's Stop ends Listen, playing or paused, and the voice sheet leads to the Listen settings (LESE-440.2)", async ({
		page,
	}) => {
		await openOnNewReader(page);
		const listen = page.getByRole("button", { name: "Listen", exact: true });
		const controls = page.locator(".read-aloud-controls");
		await listen.click();
		await expect(controls).toBeVisible();
		await reader.stopListening(page);

		await listen.click();
		await controls.getByRole("button", { name: "Pause listening" }).click();
		await reader.stopListening(page);

		await listen.click();
		await controls.getByRole("button", { name: "Voice", exact: true }).click();
		await page
			.getByRole("dialog", { name: "Voice · English" })
			.getByRole("button", { name: "Listen settings" })
			.click();
		await expect(page).toHaveURL(/\/tabs\/settings\/read-aloud$/);
		await expect(page.getByRole("heading", { name: "Listen", exact: true })).toBeVisible();
	});

	for (const [width, zoom] of [
		[360, 1],
		[360, 1.5],
		[320, 1.5],
	]) {
		test(`at ${width} px and ${zoom * 100} % text the dock keeps two rows with every control whole (LESE-440.2)`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 780 });
			await emulateTextZoom(page, zoom);
			await openOnNewReader(page);
			await reader.startListening(page);
			const controls = page.locator(".read-aloud-controls");
			await expect(controls.getByRole("button", { name: "Stop listening" })).toBeVisible();
			const play = [
				"Sleep timer",
				"Previous sentence",
				"Pause listening",
				"Next sentence",
				"Stop listening",
			];
			const centres = [];
			for (const name of play) {
				const b = await box(controls.getByRole("button", { name }));
				centres.push(b.x + b.width / 2);
			}
			for (const [i, x] of centres.slice(1).entries())
				expect(
					x - centres[i],
					`${play[i]} and ${play[i + 1]} share no touch area`,
				).toBeGreaterThanOrEqual(43.5);

			// A running timer writes its minutes beside the moon: the widest the row gets.
			await controls.getByRole("button", { name: "Sleep timer" }).click();
			await page.getByRole("menuitem", { name: "60 minutes" }).click();
			await expect(controls.getByRole("button", { name: /^Sleep timer, / })).toBeVisible();

			const dock = await controls.evaluate((el) => {
				const { left, right } = el.getBoundingClientRect();
				const { paddingLeft, paddingRight } = getComputedStyle(el);
				const x = left + Number.parseFloat(paddingLeft);
				return { x, width: right - Number.parseFloat(paddingRight) - x };
			});
			const rows = new Set<number>();
			for (const button of await controls.getByRole("button").all()) {
				const b = await box(button);
				const name = await button.getAttribute("aria-label");
				expect(b.x, `${name} starts inside the dock`).toBeGreaterThanOrEqual(dock.x);
				expect(b.x + b.width, `${name} ends inside the dock`).toBeLessThanOrEqual(
					dock.x + dock.width,
				);
				rows.add(Math.round((b.y + b.height / 2) / 10));
			}
			expect(rows.size, "the play row and the speed row").toBe(2);
			expect(dock.x).toBeGreaterThanOrEqual(0);
			expect(dock.x + dock.width).toBeLessThanOrEqual(width);

			await speak(page, 3);
			await reader.wheel(page, 1500);
			const detached = controls.getByRole("group", { name: "Not following the voice" });
			await expect(detached).toBeVisible();
			const wide = await box(controls);
			expect(wide.x).toBeGreaterThanOrEqual(0);
			expect(wide.x + wide.width).toBeLessThanOrEqual(width);
			for (const name of ["Back to voice", "Listen from here"]) {
				const b = await box(detached.getByRole("button", { name }));
				expect(b.x, `${name} starts inside the dock`).toBeGreaterThanOrEqual(wide.x);
				expect(b.x + b.width, `${name} ends inside the dock`).toBeLessThanOrEqual(
					wide.x + wide.width,
				);
			}
		});
	}
});
