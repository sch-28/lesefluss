import { buildEpubBuffer } from "@lesefluss/book-import/test-fixtures/build-epub";
import { expect, type Page, test } from "@playwright/test";
import { installFakeSpeech, speak, spokenText, utterances } from "./helpers/fake-speech";
import {
	importEpubViaFilePicker,
	openBookFromLibrary,
	resetStorage,
	seedStrayAnchorBook,
} from "./helpers/seed";
import { reader } from "./page-objects/reader";

// A phone-width reader: these cover single-page mechanics, below the 600px wide layout.
test.use({ viewport: { width: 420, height: 800 } });

test("setting defaultReaderMode = rsvp opens new books in RSVP", async ({ page }) => {
	const title = await seedStrayAnchorBook(page);

	await page.goto("/tabs/settings/general");
	const rsvpCard = page.getByRole("button", { name: /^RSVP Flash one word at a time$/ });
	await rsvpCard.click();
	await expect(rsvpCard).toHaveAttribute("aria-pressed", "true");

	await page.goto("/tabs/library");
	await openBookFromLibrary(page, title);
	await expect(page.locator(".rsvp-display")).toBeVisible({ timeout: 5000 });
	// The text view is not shown under RSVP: nothing of the book is drawn as text.
	await expect(page.getByTestId("reader-rsvp")).toBeVisible();
	await expect(page.locator("[data-testid=reader-text] .lf-section:visible")).toHaveCount(0);
});

test("?mode=rsvp opens a book in RSVP while the default is the standard reader", async ({
	page,
}) => {
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);
	await reader.expectLoaded(page);
	const id = reader.bookIdFromUrl(page);

	await page.goto("/tabs/library");
	await page.goto(`/tabs/reader/${id}?mode=rsvp`);
	await expect(page.locator(".rsvp-display")).toBeVisible({ timeout: 5000 });
});

/**
 * ADR-0002: Word position is canonical. After a tour through every reader view,
 * a highlight is still on its word and reopening lands on the word reached
 * before the tour. A mode that reseeds from another unit on the way out drifts
 * `books.wordPosition`.
 */
test("highlight and word position survive a scroll → paged → rsvp tour", async ({ page }) => {
	const title = await seedStrayAnchorBook(page);
	await openBookFromLibrary(page, title);

	await reader.selectWords(page, "opening", "paragraph");
	const highlighted = await reader.applyHighlight(page, "yellow");
	await reader.dismissSelection(page);
	await reader.setPaginationStyle(page, "page");
	await reader.expectHighlight(page, highlighted, "yellow");
	await reader.setPaginationStyle(page, "scroll");
	await reader.expectHighlight(page, highlighted, "yellow");
	await reader.toggleRsvp(page);
	await expect(page.locator(".rsvp-display")).toBeVisible({ timeout: 5000 });
	await reader.toggleRsvp(page);
	await expect(page.locator(".rsvp-display")).toBeHidden();
	await reader.expectHighlight(page, highlighted, "yellow");

	const savePending = reader.waitForNextSave(page);
	await reader.moveToChapter(page, "2: Second");
	await expect(reader.text(page).getByRole("heading", { name: "TITLE 2" })).toBeInViewport({
		timeout: 5000,
	});
	await savePending;
	const chapter2Word = await reader.lastSavedWord(page);
	const id = reader.bookIdFromUrl(page);

	// RsvpView mounts at `initialWord` from lastWordRef, and hands the same word back.
	await reader.toggleRsvp(page);
	await expect(page.locator(".rsvp-display")).toBeVisible({ timeout: 5000 });
	await reader.toggleRsvp(page);
	await expect(page.locator(".rsvp-display")).toBeHidden();
	expect((await reader.savedRow(page, id))?.wordPosition).toBe(chapter2Word);

	await reader.setPaginationStyle(page, "page");
	await reader.setPaginationStyle(page, "scroll");

	await page.goto("/tabs/library");
	await openBookFromLibrary(page, title);
	const ch2 = page.locator("body").getByText("Chapter 2 opening paragraph anchors the scene.");
	await expect(ch2).toBeVisible({ timeout: 10_000 });
	await expect(ch2).toBeInViewport();
});

test.describe("RSVP links and read-aloud in an EPUB", () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	const TITLE = "Rsvp Links";
	const para = (n: number) =>
		`<p>${Array.from({ length: 12 }, (_, i) => `Para${n}w${i} quietly walks along. Then Para${n}s${i} rests.`).join(" ")}</p>`;
	const body = [
		para(0),
		"<p>Bareword see https://example.org/bare-url, now.</p>",
		'<p>Please read the <a href="https://example.com/docs">documentation</a> carefully today.</p>',
		para(1),
	].join("");
	const strip = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "");

	async function seedEpub(page: Page) {
		await installFakeSpeech(page);
		await resetStorage(page);
		const buffer = await buildEpubBuffer({
			title: TITLE,
			chapters: [{ id: "c1", href: "c1.xhtml", title: "One", body }],
			navPoints: [{ label: "One", href: "c1.xhtml" }],
		});
		await importEpubViaFilePicker(page, { buffer, fileName: "rsvp-links.epub", title: TITLE });
		await openBookFromLibrary(page, TITLE);
		await reader.expectLoaded(page);
		await reader.waitPositionQuiet(page);
	}

	async function rsvpFrom(page: Page, word: string) {
		const saved = reader.waitForNextSave(page);
		await reader.clickWord(page, word);
		await saved;
		const text = await reader.wordText(page, await reader.lastSavedWord(page));
		await page.keyboard.press("r");
		await expect(page.locator(".rsvp-display")).toBeVisible();
		return text;
	}

	test("a bare URL is a link in the text view and in RSVP, as an <a> link is", async ({ page }) => {
		await seedEpub(page);
		const bare = reader.text(page).locator("a.lf-link", { hasText: "example.org" });
		await expect(bare).toHaveCount(1);
		await expect(bare).toHaveAttribute("href", "https://example.org/bare-url");
		await bare.click();
		await reader.waitForLinkOpen(page, "https://example.org/bare-url");
		const opens = () => page.evaluate(() => window.__lesefluss_e2e_link_open?.count ?? 0);
		const openedInText = await opens();

		const start = await rsvpFrom(page, "Bareword");
		const urlWord = page.locator("button.rsvp-context-link", { hasText: "example.org" });
		await urlWord.click();
		await expect.poll(opens).toBe(openedInText + 1);
		await reader.waitForLinkOpen(page, "https://example.org/bare-url");
		expect(strip(await reader.rsvpCurrentWord(page))).toBe(strip(start));

		const docs = page.locator("button.rsvp-context-link", { hasText: "documentation" });
		await docs.click();
		await reader.waitForLinkOpen(page, "https://example.com/docs");
	});

	test("read-aloud paces RSVP: the shown word follows the spoken one", async ({ page }) => {
		await seedEpub(page);
		const start = await rsvpFrom(page, "Para0w2");
		const listen = page.locator(".rsvp-wpm-stepper").getByRole("button", { name: "Listen" });
		await listen.click();
		await expect(listen).toHaveAttribute("aria-pressed", "true");

		const before = await utterances(page);
		await page.keyboard.press("Space");
		await expect.poll(() => utterances(page)).toBeGreaterThan(before);
		const spoken = (await spokenText(page)).split(/\s+/);
		expect(strip(spoken[0] ?? "")).toBe(strip(start));
		await speak(page, 4);
		await expect
			.poll(async () => strip(await reader.rsvpCurrentWord(page)))
			.toBe(strip(spoken[3] ?? ""));
	});
});
