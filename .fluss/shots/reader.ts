import type { Page } from "@playwright/test";
import { installFakeSpeech } from "../../apps/capacitor/e2e/helpers/fake-speech";
import type { DictionaryLookupResponse } from "../../packages/core/src/dictionary";
import type { ShotContext, ShotScreen } from "./define";
import {
	bookId,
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
	/** Before the reader opens: routes and init scripts. */
	prepare?: (page: Page) => Promise<void>;
	/** What the reader shows once open, before `act`. */
	opened?: (page: Page) => Promise<unknown>;
	/** Reaches the screen's state through the reader's own controls. */
	act?: (page: Page) => Promise<unknown>;
	/** False when the ref has no such screen. */
	probe?: (page: Page) => Promise<boolean>;
};

const NEW_READER = "58b5e2c8";
const PDF_PAGES_AND_SHOW_ROW = "70ed7eab";
const TIMEOUT = 15_000;
const TEXT_HOST = "[data-testid=labs-reader-text][data-layout]";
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

async function openAppearance(page: Page): Promise<void> {
	await button(page, "Appearance").click();
	await visible(page, ".appearance-popover-content");
}

/** Page layout at the smallest text size with Compact spacing: the least room above the first line. */
async function tightestPages(page: Page): Promise<void> {
	await openAppearance(page);
	const popover = page.locator(".appearance-popover-content");
	await popover.getByRole("radio", { name: "Compact", exact: true }).click();
	const smaller = popover.getByRole("button", { name: "Decrease text size", exact: true });
	// The stepper is aria-disabled at its end, which an ordinary click would wait on for good.
	while ((await smaller.getAttribute("aria-disabled")) !== "true")
		await smaller.click({ force: true });
	await popover
		.getByRole("group", { name: "Layout", exact: true })
		.getByRole("radio", { name: "Page", exact: true })
		.click();
	await page.keyboard.press("Escape");
	await popover.waitFor({ state: "detached", timeout: TIMEOUT });
	await visible(page, "[data-testid=labs-reader-text][data-layout=page]");
}

async function browseToChapter(page: Page): Promise<void> {
	await openMore(page, "Contents and annotations");
	await page.getByRole("dialog").getByRole("button", { name: "Chapter III" }).click();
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
		.locator("[data-testid=labs-scrub-bar]:not(.reader-progress-bar--resting)")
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
		content: "[data-testid=labs-reader-pages] button:disabled { will-change: opacity; }",
	});
}

const SPECS: ReaderSpec[] = [
	{ id: "reader-new" },
	{ id: "reader-new-bar", act: showBar },
	{ id: "reader-new-appearance", act: openAppearance },
	{ id: "reader-new-more", act: (page) => openMore(page) },
	{
		id: "reader-new-contents",
		act: async (page) => {
			await openMore(page, "Contents and annotations");
			await page
				.getByRole("dialog")
				.getByRole("heading", { name: "Contents and annotations" })
				.waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-search",
		act: async (page) => {
			await openMore(page, "Search in book");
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
				.locator("ul li button", { hasText: "Filby" })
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
		id: "reader-new-listen",
		prepare: installFakeSpeech,
		act: async (page) => {
			const listen = button(page, "Listen");
			if (await listen.isVisible()) await listen.click();
			else await openMore(page, "Listen");
			await button(page, "Pause listening").first().waitFor({ timeout: TIMEOUT });
			await moreMenu(page).waitFor({ state: "detached", timeout: TIMEOUT });
		},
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
			await page
				.locator(".appearance-popover-content")
				.getByRole("group", { name: "Layout", exact: true })
				.getByRole("radio", { name: "Page", exact: true })
				.click();
			await page.keyboard.press("Escape");
			await page
				.locator(".appearance-popover-content")
				.waitFor({ state: "detached", timeout: TIMEOUT });
			await page
				.locator("[data-testid=labs-reader-text][data-layout=page]")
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
		opened: pagesOpened,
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
			await page.getByRole("group", { name: "Show", exact: true }).waitFor({ timeout: TIMEOUT });
		},
	},
	{
		id: "reader-new-pdf-show-pages",
		book: "pdf",
		since: PDF_PAGES_AND_SHOW_ROW,
		view: "pages",
		opened: pagesOpened,
		act: async (page) => {
			await openAppearance(page);
			await page.getByRole("group", { name: "Show", exact: true }).waitFor({ timeout: TIMEOUT });
		},
	},
];

function bookOf(ctx: ShotContext, book: ReaderBook): string {
	if (book === "pending") return PENDING_CHAPTER_ID;
	return bookId(ctx, book === "pdf" ? PDF_TITLE : "Moby Dick");
}

/** The new reader's screens, from the commit that brought each one. */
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
			await ensureLibrary(page, ctx, READER_STATE, { dirty: true });
			const id = bookOf(ctx, spec.book ?? "prose");
			await page.evaluate(
				({ id, view }) => {
					localStorage.setItem("lesefluss:labs-unlocked", "1");
					localStorage.setItem("lesefluss:labs-new-reader", "1");
					if (view) localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view }));
				},
				{ id, view: spec.view },
			);
			await page.addInitScript({ content: NAME_SHIM });
			await spec.prepare?.(page);
			await page.goto(new URL(`/tabs/reader/${id}`, ctx.baseUrl).href);
			await page.getByTestId("labs-reader").waitFor({ timeout: TIMEOUT });
			await (spec.opened ?? textOpened)(page);
			await opts.settled(page);
			await spec.act?.(page);
		},
		ready: opts.settled,
		capture: "fullPage",
	}));
}
