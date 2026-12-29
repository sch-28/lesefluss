import type { Page } from "@playwright/test";
import { installFakeSpeech } from "../../apps/capacitor/e2e/helpers/fake-speech";
import type { DictionaryLookupResponse } from "../../packages/core/src/dictionary";
import { stubMusic } from "./catalog";
import type { ShotContext, ShotScreen } from "./define";
import { DICTIONARIES_SINCE, importShotDictionary, SHOT_ENTRY_TEXT } from "./dictionary";
import {
	bookId,
	DRAWN_STATE,
	ensureLibrary,
	NAME_SHIM,
	PDF_TITLE,
	PENDING_CHAPTER_ID,
	READER_STATE,
} from "./library";

type ReaderBook = "prose" | "pdf" | "pending";

type ReaderSpec = {
	id: string;
	book?: ReaderBook;
	/** The first commit with the screen; the new reader with its sheets and bars by default. */
	since?: string;
	dataState?: "loading";
	/** The PDF's view, a per-device choice the reader keeps in localStorage. */
	view?: "text" | "pages";
	/** The page layout picked for the book; without a pick a page book follows the text layout, Scroll by default. */
	pageLayout?: "single";
	/** The PDF's pages have drawings and notes. */
	drawn?: boolean;
	/** Before the reader opens: routes and init scripts. */
	prepare?: (page: Page) => Promise<void>;
	/** What the reader shows once open, before `act`. */
	opened?: (page: Page) => Promise<unknown>;
	/** Reaches the screen's state through the reader's own controls. */
	act?: (page: Page) => Promise<unknown>;
	/** False when the ref has no such screen. */
	probe?: (page: Page) => Promise<boolean>;
	/** The window as it is: a full-page shot resizes the window and at times paints a scrolled dialog from its top. */
	isWindowOnly?: boolean;
};

const NEW_READER = "58b5e2c8";
const PDF_PAGES_AND_SHOW_ROW = "70ed7eab";
/** The last commit without the mixer, which is not-in-ref there by its probe. */
export const AMBIENCE_SINCE = "b5d85760";
/** The last commit without saved mixes, as above. */
const SAVED_MIX_SINCE = "786b6604";
const TIMEOUT = 15_000;
const TEXT_HOST = "[data-testid=reader-text][data-layout]";
const WORD = "geometry";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const visible = (page: Page, selector: string) =>
	page.locator(selector).first().waitFor({ timeout: TIMEOUT });

const textOpened = (page: Page) =>
	page.locator(TEXT_HOST).getByText("Time Traveller").first().waitFor({ timeout: TIMEOUT });

/** A menu with a mouse, a bottom sheet of buttons on touch. */
const moreMenu = (page: Page) => page.getByRole("menu").or(page.getByRole("dialog"));

async function openMore(page: Page, item?: string): Promise<void> {
	await button(page, "More actions").click();
	await moreMenu(page).waitFor({ timeout: TIMEOUT });
	if (!item) return;
	await page
		.getByRole("menuitem", { name: item, exact: true })
		.or(page.getByRole("dialog").getByRole("button", { name: item, exact: true }))
		.click();
}

/** The action's header icon, or its ⋯ entry where the row has no room for it (every row up to 3.1.0's 49144329). */
async function pickAction(page: Page, name: string): Promise<void> {
	await button(page, "More actions").waitFor({ timeout: TIMEOUT });
	const icon = page.locator("header").getByRole("button", { name, exact: true });
	if (await icon.isVisible()) await icon.click();
	else await openMore(page, name);
}

async function openAppearance(page: Page): Promise<void> {
	await button(page, "Appearance").click();
	await visible(page, ".appearance-popover-content");
}

const MAX_SIZE_STEPS = 20;

const appearancePopover = (page: Page) => page.locator(".appearance-popover-content");

/** The reader's Layout pick; on a wide window it sits in the popover's Layout view. */
async function pickLayout(page: Page, layout: "Scroll" | "Page"): Promise<void> {
	const popover = appearancePopover(page);
	const row = popover.locator("button[data-appearance-row=layout]");
	if (await row.count()) {
		await row.click({ timeout: TIMEOUT });
		await popover.getByTestId("appearance-layout").waitFor({ timeout: TIMEOUT });
	}
	await popover
		.getByRole("group", { name: "Layout", exact: true })
		.getByRole("radio", { name: layout, exact: true })
		.click({ timeout: TIMEOUT });
}

async function closeAppearance(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await appearancePopover(page).waitFor({ state: "detached", timeout: TIMEOUT });
}

async function smallestTextSize(page: Page): Promise<void> {
	const popover = appearancePopover(page);
	const smaller = popover.getByRole("button", { name: "Decrease text size", exact: true });
	const size = popover
		.getByRole("group", { name: "Text size", exact: true })
		.locator("[aria-live]");
	for (let step = 0; step < MAX_SIZE_STEPS; step++) {
		if ((await smaller.getAttribute("aria-disabled")) === "true") return;
		const before = await size.textContent();
		await smaller.click({ timeout: TIMEOUT });
		// The stepper renders its new size and its aria-disabled together; a click before that
		// render can land on a button that turns aria-disabled and then waits on it for good.
		await page.waitForFunction(
			({ el, before }) => el?.textContent !== before,
			{ el: await size.elementHandle(), before },
			{ timeout: TIMEOUT },
		);
	}
	throw new Error(`text size still above its minimum after ${MAX_SIZE_STEPS} steps`);
}

/** Page layout at the smallest text size with Compact spacing: the least room above the first line. */
async function tightestPages(page: Page): Promise<void> {
	await openAppearance(page);
	await appearancePopover(page)
		.getByRole("radio", { name: "Compact", exact: true })
		.click({ timeout: TIMEOUT });
	await smallestTextSize(page);
	await pickLayout(page, "Page");
	await closeAppearance(page);
	await visible(page, "[data-testid=reader-text][data-layout=page]");
}

const ambienceEntry = (page: Page) =>
	button(page, "Ambient sound").or(
		page.getByRole("menuitem", { name: "Ambient sound", exact: true }),
	);

const START_AMBIENCE = "Start ambient sound";
const STOP_AMBIENCE = "Stop ambient sound";
/** Refs up to 3.1.0's e5044ebd have a switch where the Start and Stop button is. */
const ambienceSwitch = (page: Page) => page.getByRole("switch", { name: "Ambient sound" });

const ambienceOn = (page: Page) => page.getByRole("button", { name: /^Ambient sound( is|,) on/ });

/** The mixer with a mix playing; stays on the open menu where the ref has no mixer. */
async function playAmbience(page: Page): Promise<void> {
	if (!(await ambienceEntry(page).isVisible())) await openMore(page);
	if (!(await ambienceEntry(page).isVisible())) return;
	await ambienceEntry(page).click();
	await ambienceSwitch(page).or(button(page, START_AMBIENCE)).waitFor({ timeout: TIMEOUT });
	if (await ambienceSwitch(page).isVisible()) await ambienceSwitch(page).click();
	await button(page, "Rainy café").click();
	await page.getByText("2 of 5").waitFor({ timeout: TIMEOUT });
}

const PIANO_TITLE = "Beethoven: Moonlight Sonata: I. Adagio sostenuto";
/** The shuffle plays each of the five pieces once before one comes again. */
const MAX_SKIPS = 10;

/** The mixer playing the piece with the longest title; stays on the mixer where the ref has no piano. */
async function playPiano(page: Page): Promise<void> {
	await playAmbience(page);
	const download = page.getByRole("button", { name: /^Download piano pieces/ });
	const isOffered = await download.waitFor({ timeout: 3_000 }).then(
		() => true,
		() => false,
	);
	if (!isOffered) return;
	await download.click();
	await page.getByText("Piano pieces are on this device").waitFor({
		state: "attached",
		timeout: TIMEOUT,
	});
	const line = page.locator("[data-music]");
	const skip = button(page, "Skip this piece");
	for (let i = 0; i < MAX_SKIPS; i++) {
		await skip.waitFor({ timeout: TIMEOUT });
		const title = await line.textContent();
		if (title?.includes(PIANO_TITLE)) return;
		await skip.click();
		await page.waitForFunction(
			(before) => document.querySelector("[data-music]")?.textContent !== before,
			title,
			{ timeout: TIMEOUT },
		);
	}
	throw new Error(`"${PIANO_TITLE}" did not play in ${MAX_SKIPS} skips`);
}

/** "Save mix" open over the mixer; stays on the mixer where the ref cannot save one. */
async function openSaveMix(page: Page): Promise<boolean> {
	await playAmbience(page);
	const save = button(page, "Save mix");
	if (!(await save.isVisible())) return false;
	await save.click();
	await page.getByRole("textbox", { name: "Mix name" }).waitFor({ timeout: TIMEOUT });
	return true;
}

async function saveMix(page: Page): Promise<void> {
	if (!(await openSaveMix(page))) return;
	await page.getByRole("textbox", { name: "Mix name" }).fill("Night train home");
	await button(page, "Save").click();
	await button(page, "More for Night train home").waitFor({ timeout: TIMEOUT });
}

async function browseToChapter(page: Page): Promise<void> {
	await pickAction(page, "Contents and annotations");
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Chapter III" })
		.click({ timeout: TIMEOUT });
	await page.getByTestId("browse-bar").waitFor({ timeout: TIMEOUT });
	await page.getByRole("dialog").waitFor({ state: "detached", timeout: TIMEOUT });
}

/** The reader's own selection over the word, made by a mouse drag across it (LESE-274); returns the word's centre. */
async function selectWord(page: Page, word = WORD): Promise<{ x: number; y: number }> {
	const box = await page.evaluate(
		({ host, word }) => {
			const walker = document.createTreeWalker(
				document.querySelector(host) as Node,
				NodeFilter.SHOW_TEXT,
			);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				const start = node.textContent?.search(new RegExp(`\\b${word}\\b`)) ?? -1;
				if (start < 0) continue;
				const range = document.createRange();
				range.setStart(node, start);
				range.setEnd(node, start + word.length);
				const { left, right, top, bottom } = range.getBoundingClientRect();
				return { left, right, y: (top + bottom) / 2 };
			}
			return null;
		},
		{ host: TEXT_HOST, word },
	);
	if (!box) throw new Error(`no "${word}" in the reader`);
	await page.mouse.move(box.left + 1, box.y);
	await page.mouse.down();
	await page.mouse.move(box.right - 1, box.y, { steps: 4 });
	await page.mouse.up();
	await page.getByRole("toolbar", { name: "Selection" }).waitFor({ timeout: TIMEOUT });
	return { x: (box.left + box.right) / 2, y: box.y };
}

const clearSelection = (page: Page) =>
	page.locator(TEXT_HOST).dispatchEvent("keydown", { key: "Escape", bubbles: true });

/** A tap on blank space in scroll, the middle in page: neither moves the position. */
async function showBar(page: Page): Promise<void> {
	const host = page.locator(TEXT_HOST);
	const box = await host.locator("[tabindex]").first().boundingBox();
	if (!box) throw new Error("no reader view");
	const isPage = (await host.getAttribute("data-layout")) === "page";
	await page.mouse.click(isPage ? box.x + box.width / 2 : box.x + 4, box.y + box.height / 2);
	await page
		.locator("[data-testid=reader-scrub-bar]:not(.reader-progress-bar--resting)")
		.waitFor({ timeout: TIMEOUT });
}

async function stubDictionary(page: Page): Promise<void> {
	const body: DictionaryLookupResponse = {
		query: WORD,
		requested: "en",
		chain: ["en"],
		entry: {
			word: WORD,
			lang: "en",
			senses: [
				{
					partOfSpeech: "noun",
					gloss: "The branch of mathematics dealing with points, lines, surfaces and solids.",
					example: "The geometry they taught you at school.",
				},
				{
					partOfSpeech: "noun",
					gloss: "The shape and relative arrangement of parts.",
					example: null,
				},
			],
		},
		lemma: null,
		attribution: {
			source: "Wiktionary",
			license: "CC BY-SA 4.0",
			url: "https://en.wiktionary.org/wiki/geometry",
		},
	};
	await page.route(
		(url) => url.pathname.endsWith("/dictionary"),
		(route) =>
			route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }),
	);
}

const heldFetches = new WeakMap<Page, Promise<unknown>>();

// Never answered: the chapter stays in its fetch, the state a slow open shows.
async function holdChapterFetch(page: Page): Promise<void> {
	await page.route("**/proxy/article", () => {});
	heldFetches.set(page, page.waitForRequest("**/proxy/article", { timeout: TIMEOUT }));
}

async function pagesOpened(page: Page): Promise<void> {
	await visible(page, "[data-testid=page-view-page][data-status=drawn]");
	// The you-are-here mark fades out on a timer; a shot either side of it differs.
	await visible(page, "[data-testid=page-here-mark][data-shown=false]");
	// Chromium blends the half-transparent disabled turn button one colour step apart from load to
	// load; its own layer blends it the same way every time.
	await page.addStyleTag({
		content: "[data-testid=reader-pages] button:disabled { will-change: opacity; }",
	});
}

const canDraw = (page: Page) => page.getByRole("button", { name: /^Colour and width/ }).isVisible();

async function startDrawing(page: Page): Promise<void> {
	await page.evaluate(() => localStorage.setItem("lesefluss:draw-hint-seen", "1"));
	const start = page.getByTestId("draw-start");
	if (!(await start.isVisible())) return;
	await start.click();
	await page.getByRole("button", { name: /^Colour and width/ }).waitFor({ timeout: TIMEOUT });
}

async function startListening(page: Page): Promise<void> {
	await pickAction(page, "Listen");
	await button(page, "Pause listening").first().waitFor({ timeout: TIMEOUT });
	await moreMenu(page).waitFor({ state: "detached", timeout: TIMEOUT });
}

const drawingsList = (page: Page) => page.getByTestId("drawings-page").first();

async function openDrawings(page: Page): Promise<void> {
	await pickAction(page, "Contents and annotations");
	const tab = page.getByRole("dialog").getByRole("radio", { name: /^Drawings/ });
	const has = await tab.waitFor({ timeout: 3_000 }).then(
		() => true,
		() => false,
	);
	if (!has) return;
	await tab.click();
	await drawingsList(page).waitFor({ timeout: TIMEOUT });
}

const SPECS: ReaderSpec[] = [
	{ id: "reader-new" },
	{ id: "reader-new-bar", act: showBar },
	{ id: "reader-new-appearance", act: openAppearance },
	{ id: "reader-new-more", act: (page) => openMore(page) },
	{
		id: "reader-new-contents",
		act: async (page) => {
			await pickAction(page, "Contents and annotations");
			await page
				.getByRole("dialog")
				.getByRole("heading", { name: "Contents and annotations" })
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-search",
		act: async (page) => {
			await pickAction(page, "Search in book");
			const input = page.getByPlaceholder("Search in book…");
			// The sheet focuses its input late; a fill before that ends with the query selected or not.
			await input.waitFor({ timeout: TIMEOUT });
			await page.waitForFunction(
				(el) => document.activeElement === el,
				await input.elementHandle(),
				{ timeout: TIMEOUT },
			);
			await input.fill("Filby");
			await page
				.getByRole("dialog")
				.getByRole("button", { name: /Filby/ })
				.first()
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{ id: "reader-new-selection", act: (page) => selectWord(page) },
	{
		id: "reader-new-highlight",
		act: async (page) => {
			const at = await selectWord(page);
			await button(page, "Highlight").click();
			await page.getByRole("toolbar", { name: "Highlight" }).waitFor({ timeout: TIMEOUT });
			await clearSelection(page);
			await page.getByRole("toolbar").waitFor({ state: "detached", timeout: TIMEOUT });
			// The toolbar shows the optimistic row; a tap before the saved row paints is a plain word tap.
			await page.waitForFunction(
				() => (CSS.highlights.get("lf-highlight-yellow")?.size ?? 0) > 0,
				null,
				{
					timeout: TIMEOUT,
				},
			);
			await page.mouse.click(at.x, at.y);
			await page
				.getByRole("toolbar", { name: "Highlight" })
				.getByRole("button", { name: "Delete", exact: true })
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-note",
		act: async (page) => {
			await selectWord(page);
			await button(page, "Note").click();
			await page
				.getByRole("dialog")
				.getByPlaceholder("Add a note to this highlight…")
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-dictionary",
		prepare: stubDictionary,
		act: async (page) => {
			await selectWord(page);
			await button(page, "Look up").click();
			await page
				.getByRole("dialog")
				.getByText("The branch of mathematics", { exact: false })
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-dictionary-offline",
		since: DICTIONARIES_SINCE,
		prepare: async (page) => {
			await page.route(
				(url) => url.pathname.endsWith("/dictionary"),
				(route) => route.abort("internetdisconnected"),
			);
			await page.goto(new URL("/tabs/settings/dictionaries", page.url()).href);
			await importShotDictionary(page);
		},
		act: async (page) => {
			// The app reads the offline event; a context set offline would cut the preview server too.
			await page.evaluate(() => window.dispatchEvent(new Event("offline")));
			await selectWord(page);
			await button(page, "Look up").click();
			await page
				.getByRole("dialog")
				.getByText(SHOT_ENTRY_TEXT, { exact: false })
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-listen",
		prepare: installFakeSpeech,
		act: startListening,
	},
	{
		id: "reader-new-listen-voice",
		prepare: installFakeSpeech,
		act: async (page) => {
			await startListening(page);
			await button(page, "Voice").click();
			await button(page, "Speech engine default").waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-ambience",
		since: AMBIENCE_SINCE,
		prepare: stubMusic,
		act: playAmbience,
		probe: (page) => ambienceSwitch(page).or(button(page, STOP_AMBIENCE)).isVisible(),
	},
	{
		id: "reader-new-ambience-stopped",
		since: AMBIENCE_SINCE,
		prepare: stubMusic,
		act: async (page) => {
			await playAmbience(page);
			if (!(await page.getByText("2 of 5").isVisible())) return;
			await ambienceSwitch(page).or(button(page, STOP_AMBIENCE)).click();
			await ambienceSwitch(page).or(button(page, START_AMBIENCE)).waitFor({ timeout: TIMEOUT });
		},
		probe: (page) => ambienceSwitch(page).or(button(page, START_AMBIENCE)).isVisible(),
	},
	{
		id: "reader-new-ambience-save",
		since: SAVED_MIX_SINCE,
		prepare: stubMusic,
		act: async (page) => {
			if (await openSaveMix(page)) await page.getByRole("textbox", { name: "Mix name" }).fill("");
		},
		probe: (page) => page.getByRole("textbox", { name: "Mix name" }).isVisible(),
	},
	{
		id: "reader-new-ambience-saved",
		since: SAVED_MIX_SINCE,
		prepare: stubMusic,
		act: saveMix,
		probe: (page) => button(page, "More for Night train home").isVisible(),
	},
	{
		id: "reader-new-ambience-update",
		since: SAVED_MIX_SINCE,
		prepare: stubMusic,
		act: async (page) => {
			await saveMix(page);
			if (!(await button(page, "More for Night train home").isVisible())) return;
			await button(page, "Deep focus").click();
			await button(page, "More for Night train home").click();
			await page.getByText("Rename").waitFor({ timeout: TIMEOUT });
		},
		probe: (page) => page.getByText("Rename").isVisible(),
	},
	{
		id: "reader-new-ambience-cue",
		since: AMBIENCE_SINCE,
		prepare: stubMusic,
		act: async (page) => {
			await playAmbience(page);
			await page.keyboard.press("Escape");
			await page.getByRole("dialog").waitFor({ state: "detached", timeout: TIMEOUT });
			// The recordings load first.
			await ambienceOn(page).waitFor({ timeout: TIMEOUT });
		},
		probe: (page) => ambienceOn(page).isVisible(),
	},
	{
		id: "reader-new-ambience-piano",
		since: AMBIENCE_SINCE,
		prepare: stubMusic,
		act: playPiano,
		isWindowOnly: true,
		probe: (page) => page.locator("[data-music]").getByText(PIANO_TITLE).isVisible(),
	},
	{
		id: "reader-new-rsvp",
		act: async (page) => {
			await button(page, "Switch to RSVP reader").click();
			await button(page, "Play").waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-rsvp-settings",
		act: async (page) => {
			await button(page, "Switch to RSVP reader").click();
			await button(page, "RSVP settings").click();
			await page
				.getByRole("dialog")
				.getByRole("heading", { name: "RSVP settings" })
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-page",
		act: async (page) => {
			await openAppearance(page);
			await pickLayout(page, "Page");
			await closeAppearance(page);
			await page
				.locator("[data-testid=reader-text][data-layout=page]")
				.getByText("Time Traveller")
				.first()
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-browse",
		act: browseToChapter,
	},
	{
		id: "reader-new-page-browse-tight",
		act: async (page) => {
			await tightestPages(page);
			await browseToChapter(page);
		},
	},
	{
		id: "reader-new-leave-browse",
		act: async (page) => {
			await browseToChapter(page);
			await button(page, "Back").click();
		},
		probe: (page) =>
			page
				.getByTestId("leave-browse-dialog")
				.waitFor({ timeout: 3_000 })
				.then(
					() => true,
					() => false,
				),
	},
	{
		id: "reader-new-loading",
		book: "pending",
		dataState: "loading",
		prepare: holdChapterFetch,
		opened: async (page) => {
			await heldFetches.get(page);
			await page
				.getByRole("status")
				.getByText("Opening the book")
				.first()
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-pdf-pages",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		// The you-are-here mark and the turn buttons this screen waits for are the one-page layout's.
		pageLayout: "single",
		opened: pagesOpened,
	},
	{
		id: "reader-new-pdf-more",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		pageLayout: "single",
		opened: pagesOpened,
		act: (page) => openMore(page),
	},
	{
		id: "reader-new-pdf-draw",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		pageLayout: "single",
		opened: pagesOpened,
		act: startDrawing,
		probe: canDraw,
	},
	{
		id: "reader-new-pdf-drawings",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		pageLayout: "single",
		drawn: true,
		opened: pagesOpened,
		act: openDrawings,
		probe: (page) => drawingsList(page).isVisible(),
	},
	{
		id: "reader-new-pdf-text-drawings",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "text",
		drawn: true,
		opened: (page) =>
			page.locator(TEXT_HOST).getByText("Page 1 begins").first().waitFor({ timeout: TIMEOUT }),
		act: openDrawings,
		probe: (page) => drawingsList(page).isVisible(),
	},
	{
		id: "reader-new-pdf-draw-colours",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		pageLayout: "single",
		opened: pagesOpened,
		act: async (page) => {
			await startDrawing(page);
			if (!(await canDraw(page))) return;
			await page.getByRole("button", { name: /^Colour and width/ }).click();
			await page.getByTestId("draw-color-blue").waitFor({ timeout: TIMEOUT });
		},
		probe: (page) => page.getByTestId("draw-color-blue").isVisible(),
	},
	{
		id: "reader-new-pdf-show-text",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "text",
		opened: (page) =>
			page.locator(TEXT_HOST).getByText("Page 1 begins").first().waitFor({ timeout: TIMEOUT }),
		act: async (page) => {
			await openAppearance(page);
			await page.getByRole("group", { name: "Read as", exact: true }).waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-pdf-show-pages",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		// The you-are-here mark and the turn buttons this screen waits for are the one-page layout's.
		pageLayout: "single",
		opened: pagesOpened,
		act: async (page) => {
			await openAppearance(page);
			await page.getByRole("group", { name: "Read as", exact: true }).waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-pdf-crop",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		pageLayout: "single",
		opened: pagesOpened,
		act: async (page) => {
			await openAppearance(page);
			await appearancePopover(page).getByRole("button", { name: "More page options" }).click();
			const crop = appearancePopover(page).getByRole("switch", { name: /Crop margins/ });
			const has = await crop.waitFor({ timeout: 3_000 }).then(
				() => true,
				() => false,
			);
			if (!has) return;
			await crop.scrollIntoViewIfNeeded();
			await crop.click();
			await appearancePopover(page)
				.locator('[role=switch][aria-checked=true][aria-label="Crop margins"]')
				.waitFor({ timeout: TIMEOUT });
		},
		probe: (page) =>
			page
				.getByRole("switch", { name: /Crop margins/ })
				.waitFor({ timeout: 3_000 })
				.then(
					() => true,
					() => false,
				),
	},
];

function bookOf(ctx: ShotContext, book: ReaderBook): string {
	if (book === "pending") return PENDING_CHAPTER_ID;
	return bookId(ctx, book === "pdf" ? PDF_TITLE : "Moby Dick");
}

/** The reader's screens, from the commit that brought each one. */
export function newReaderScreens(opts: {
	paths: string[];
	settled: (page: Page) => Promise<void>;
}): ShotScreen<Page>[] {
	return SPECS.map((spec) => ({
		id: spec.id,
		area: "reader",
		since: spec.since ?? NEW_READER,
		...(spec.dataState ? { dataState: spec.dataState } : {}),
		...(spec.probe ? { probe: spec.probe } : {}),
		route: "/tabs/reader/$id",
		paths: opts.paths,
		go: async (page, ctx) => {
			await ensureLibrary(page, ctx, spec.drawn ? DRAWN_STATE : READER_STATE, { dirty: true });
			const id = bookOf(ctx, spec.book ?? "prose");
			await page.evaluate(
				({ id, view, pageLayout }) => {
					if (view) localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view }));
					if (pageLayout) localStorage.setItem(`lesefluss:page-layout:${id}`, pageLayout);
				},
				{ id, view: spec.view, pageLayout: spec.pageLayout },
			);
			await page.addInitScript({ content: NAME_SHIM });
			await spec.prepare?.(page);
			await page.goto(new URL(`/tabs/reader/${id}`, ctx.baseUrl).href);
			await page.getByTestId("reader-shell").waitFor({ timeout: TIMEOUT });
			await (spec.opened ?? textOpened)(page);
			await opts.settled(page);
			await spec.act?.(page);
		},
		ready: opts.settled,
		capture: spec.isWindowOnly ? "viewport" : "fullPage",
	}));
}
