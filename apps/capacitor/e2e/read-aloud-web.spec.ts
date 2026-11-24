import { expect, type Page, test } from "@playwright/test";
import { bigBookFixture } from "./helpers/big-book";
import { installFakeSpeech, speak, spokenText, utterances } from "./helpers/fake-speech";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/**
 * Read aloud in the web build, on the Web Speech engine over a fake
 * `speechSynthesis` that speaks only when the test says so: it starts at the
 * reader's word, the view follows the voice, the pause saves the spoken word
 * and the sitting reaches stats, and L and V work as the Listen and Back to
 * voice buttons do.
 */

const lastReadAloudSave = (page: Page) =>
	page.evaluate(
		() => window.__lesefluss_e2e_saveLog?.findLast((s) => s.source === "read-aloud")?.word ?? null,
	);

async function pressKey(page: Page, key: string) {
	await reader.blurFocusedControl(page);
	await page.keyboard.press(key);
}

async function openAtReadWord(page: Page) {
	await installFakeSpeech(page);
	const title = await seedFixture(page, bigBookFixture(), "big.epub");
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	const saved = reader.waitForNextSave(page);
	await reader.wheel(page, 2400);
	await saved;
	await reader.waitPositionQuiet(page);
	return reader.lastSavedWord(page);
}

test("L reads from the reader's word, the view follows, and L pauses at the spoken word, saved and counted", async ({
	page,
}) => {
	// Fakes the clock so the noise floor's minute of listening costs no wall time.
	await page.clock.install();
	const read = await openAtReadWord(page);
	const bookId = reader.bookIdFromUrl(page);

	await pressKey(page, "l");
	await expect.poll(() => utterances(page)).toBe(1);
	await expect(page.getByRole("button", { name: "Pause listening" }).first()).toBeVisible();
	const firstSpoken = (await spokenText(page)).split(/\s+/)[0];
	const readWord = await page.locator(`span[data-word="${read}"]`).first().textContent();
	expect(firstSpoken, "the voice starts at the reader's word").toBe(readWord?.trim());

	const top = await reader.scrollModeTopWord(page);
	// In steps, so the engine is handed the next segments as it runs low.
	for (let i = 0; i < 30; i++) {
		await speak(page, 20);
		await page.waitForTimeout(30);
	}
	await expect
		.poll(() => reader.scrollModeTopWord(page), "the view follows the voice")
		.toBeGreaterThan(top + 200);

	// A listen sitting reaches stats only after MIN_DURATION_MS. Steps stay under
	// the tracker's 15s poll throttle guard, which takes a longer gap for a suspended page.
	for (let i = 0; i < 7; i++) await page.clock.fastForward(10_000);
	await speak(page, 3);
	const saves = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);
	await pressKey(page, "l");
	await expect(page.getByRole("button", { name: "Resume listening" }).first()).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0))
		.toBeGreaterThan(saves);
	await reader.waitPositionQuiet(page);

	const spoken = await lastReadAloudSave(page);
	expect(spoken).toBeGreaterThan(read + 500);
	expect((await reader.savedRow(page, bookId))?.wordPosition).toBe(spoken);
	await expect
		.poll(
			async () =>
				(
					await page.evaluate((id) => window.__lesefluss_e2e_readBookSessions?.(id), bookId)
				)?.filter((s) => s.mode === "listen").length,
		)
		.toBe(1);

	await pressKey(page, "l");
	await expect(page.getByRole("button", { name: "Pause listening" }).first()).toBeVisible();
	await pressKey(page, "l");
	await expect(page.getByRole("button", { name: "Resume listening" }).first()).toBeVisible();
});

test("V brings the view back to the spoken word after scrolling away, as Back to voice does", async ({
	page,
}) => {
	await openAtReadWord(page);
	await pressKey(page, "l");
	await expect.poll(() => utterances(page)).toBe(1);
	await speak(page, 20);
	await reader.waitPositionQuiet(page);

	// A relayout while listening is no move of the user's: it saves nothing.
	const size = page.viewportSize() ?? { width: 1280, height: 720 };
	await reader.expectNoSaveDuring(page, async () => {
		await page.setViewportSize({ width: 900, height: size.height });
		await page.waitForTimeout(300);
		await page.setViewportSize(size);
	});
	const following = await reader.scrollModeTopWord(page);

	await reader.wheel(page, 3000);
	const backToVoice = page.getByRole("button", { name: "Back to voice" });
	await expect(backToVoice).toBeVisible();
	await expect.poll(() => reader.scrollModeTopWord(page)).toBeGreaterThan(following + 100);

	await pressKey(page, "v");
	await expect(backToVoice).toHaveCount(0);
	await expect
		.poll(async () => Math.abs((await reader.scrollModeTopWord(page)) - following))
		.toBeLessThan(100);
});
