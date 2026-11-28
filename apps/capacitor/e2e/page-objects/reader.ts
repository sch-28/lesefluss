import { type ElementHandle, expect, type Locator, type Page } from "@playwright/test";
import { LONG_PRESS_MS } from "../../src/pages/reader/long-press";
import { pendingPositionKey } from "../../src/services/pending-position";
import { installBookWords, type WordBox } from "../helpers/book-words";

export type HighlightColor = "yellow" | "blue" | "orange" | "pink";

/** The reader's own selection: a mouse drag across the words (LESE-274). */
async function mouseDragRange(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
): Promise<void> {
	await page.mouse.move(from.x + 1, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x - 1, to.y, { steps: 5 });
	await page.mouse.up();
}

const TEXT_HOST = "[data-testid=labs-reader-text]";

async function scrollContainer(page: Page): Promise<ElementHandle<HTMLElement>> {
	const handle = await page.waitForSelector(`${TEXT_HOST} .lf-scroll`);
	return handle as ElementHandle<HTMLElement>;
}

/** The open book's word map, installed once its text is drawn. */
async function bookWords(page: Page): Promise<void> {
	await reader.expectLoaded(page);
	await installBookWords(page, reader.bookIdFromUrl(page));
}

async function wordBox(page: Page, text: string): Promise<WordBox> {
	await bookWords(page);
	const found = await page
		.waitForFunction((text) => window.__e2eWords?.find(text), text, { timeout: 10_000 })
		.catch(() => null);
	if (!found) throw new Error(`no drawn word reads "${text}"`);
	return (await found.jsonValue()) as WordBox;
}

async function wheelBoxTo(
	page: Page,
	box: { y: number; height: number },
	edge: "top" | "bottom",
	offsetPx: number,
): Promise<void> {
	const edges = await inScrollContainer(
		page,
		(container) => {
			const r = container.getBoundingClientRect();
			return { top: r.top, bottom: r.bottom };
		},
		null,
	);
	// Floored: scrollTop snaps to whole pixels, and rounding up would leave the
	// target a fraction above the top edge, making the next line the top word.
	const delta = edge === "top" ? box.y - edges.top - offsetPx : box.y + box.height - edges.bottom;
	await reader.wheel(page, Math.floor(delta));
}

const centre = (b: WordBox): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/** Runs `fn` against the scroll reader's scrolling element and releases the handle after. */
async function inScrollContainer<R, A>(
	page: Page,
	fn: (container: HTMLElement, arg: A) => R,
	arg: A,
): Promise<R> {
	const handle = await scrollContainer(page);
	try {
		return (await handle.evaluate(fn as never, arg as never)) as R;
	} finally {
		await handle.dispose();
	}
}

/** The stepper group named `label`, in the appearance popover or on a settings page. */
function stepper(page: Page, label: string): Locator {
	return page.getByRole("group", { name: label, exact: true });
}

/** The value a stepper shows. */
export function stepperValue(page: Page, label: string): Locator {
	return stepper(page, label).locator("span[aria-live]");
}

export function stepperIncrease(page: Page, label: string): Locator {
	return stepper(page, label).getByRole("button", { name: /^Increase /i });
}

export function stepperDecrease(page: Page, label: string): Locator {
	return stepper(page, label).getByRole("button", { name: /^Decrease /i });
}

/**
 * Dismiss the appearance popover and wait for it to leave the DOM. The popover
 * restores focus to its trigger button as it unmounts, and the reader's window
 * keydown handler ignores events whose target is interactive — so a keyboard
 * action taken before this settles would be swallowed by the trigger.
 */
async function closeAppearancePopover(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await expect(page.locator(".appearance-popover-content")).toHaveCount(0);
}

/**
 * Click a stepper's increase button and wait for the displayed value to change
 * before dismissing the popover. `useSaveSettings` writes SQLite and only then
 * invalidates the query, with no optimistic update, so a second click issued
 * before the round-trip completes recomputes from the stale value and silently
 * does nothing.
 */
async function stepUpAppearance(page: Page, label: string): Promise<void> {
	await reader.openAppearance(page);
	const value = stepperValue(page, label);
	const before = await value.textContent();
	await stepperIncrease(page, label).click();
	await expect(value).not.toHaveText(before ?? "");
	await closeAppearancePopover(page);
}

/**
 * Reader page object for the new reader, which draws plain text: words are
 * found through the stored text (helpers/book-words.ts), never through a
 * per-word element. Hides the aria-labels, the selection gesture and the
 * appearance popover behind a domain-shaped interface.
 *
 * Position is always in canonical Word position units (ADR-0002).
 */
export const reader = {
	text: (page: Page): Locator => page.locator(`${TEXT_HOST}[data-layout]`),

	expectLoaded: async (page: Page) => {
		await page.waitForURL(/\/tabs\/reader\//);
		await expect(reader.text(page)).toBeVisible();
		await expect(page.locator(`${TEXT_HOST} .lf-section`).first()).toBeAttached();
	},

	/** A drawn heading of the book (any level: the new reader keeps the book's own). */
	heading: (page: Page, text: string | RegExp): Locator =>
		page.locator(`${TEXT_HOST} :is(h1, h2, h3, h4, h5, h6)`, { hasText: text }),

	/** The box of the word whose text contains `text`: the first on screen, else the first drawn. */
	wordBox,

	clickWord: async (page: Page, text: string) => {
		const at = centre(await wordBox(page, text));
		await page.mouse.click(at.x, at.y);
	},

	wordPositionOf: async (page: Page, text: string): Promise<number> =>
		(await wordBox(page, text)).word,

	/** Position of the first word drawn inside `scope` (a paragraph, a figure's sibling). */
	firstWordPositionIn: async (scope: Locator): Promise<number> => {
		await bookWords(scope.page());
		const word = await scope.evaluate((el) => window.__e2eWords?.firstIn(el) ?? null);
		if (word === null) throw new Error("no word drawn in the given element");
		return word;
	},

	/** `word`'s text as the book stores it. */
	wordText: async (page: Page, word: number): Promise<string> => {
		await bookWords(page);
		return page.evaluate((word) => window.__e2eWords?.text(word) ?? "", word);
	},

	/** The words a decoration paints, e.g. "active" (the tapped word), "selection", "search", "glossary". */
	decoratedWords: async (
		page: Page,
		group: "active" | "selection" | "search" | "glossary",
	): Promise<number[]> => {
		await bookWords(page);
		return page.evaluate((name) => {
			const words: number[] = [];
			for (const [from, to] of window.__e2eWords?.paintedWords(name) ?? [])
				for (let w = from; w <= to; w++) words.push(w);
			return words;
		}, `lf-${group}`);
	},

	/** Whether `word` is drawn inside the reader's view. */
	isWordInView: async (page: Page, word: number): Promise<boolean> => {
		const box = await reader.boxOfWord(page, word);
		if (!box) return false;
		const frame = await reader.text(page).boundingBox();
		if (!frame) return false;
		const y = box.y + box.height / 2;
		const x = box.x + box.width / 2;
		return (
			y >= frame.y && y <= frame.y + frame.height && x >= frame.x && x <= frame.x + frame.width
		);
	},

	/** Whether a word whose text contains `label` is drawn inside the reader's view; false when none is drawn. */
	isLabelInView: async (page: Page, label: string): Promise<boolean> => {
		await bookWords(page);
		const word = await page.evaluate(
			(label) => window.__e2eWords?.find(label)?.word ?? null,
			label,
		);
		return word !== null && reader.isWordInView(page, word);
	},

	lastWordPositionIn: async (scope: Locator): Promise<number> => {
		await bookWords(scope.page());
		const word = await scope.evaluate((el) => window.__e2eWords?.lastIn(el) ?? null);
		if (word === null) throw new Error("no word drawn in the given element");
		return word;
	},

	/** The box of `word`'s first line, or null when it is not drawn. */
	boxOfWord: async (page: Page, word: number): Promise<WordBox | null> => {
		await bookWords(page);
		return page.evaluate((word) => window.__e2eWords?.box(word) ?? null, word);
	},

	/** The word the scroll view takes for its position at rest: the first whose line is at least half below the top edge. */
	scrollModeTopWord: async (page: Page): Promise<number> => {
		await bookWords(page);
		return page.evaluate(() => {
			if (!window.__e2eWords) throw new Error("the book-words hook is not installed");
			return window.__e2eWords.topWord();
		});
	},

	/**
	 * Waits out `ms` and then `frames` painted frames, so whatever the list does in
	 * its next frames (a scroll end, a correction) has happened, at any frame rate.
	 */
	waitFramesIdle: async (page: Page, frames = 3, ms = 500) => {
		await page.evaluate(
			async ({ frames, ms }) => {
				await new Promise((resolve) => setTimeout(resolve, ms));
				for (let i = 0; i < frames; i++) await new Promise(requestAnimationFrame);
			},
			{ frames, ms },
		);
	},

	/** Waits for the reader to show its text, which it does once the open has placed it. */
	waitRevealed: async (page: Page) => {
		await expect(reader.text(page)).toBeVisible();
		await reader.waitFramesIdle(page, 2, 0);
	},

	/**
	 * Wheels until `target`'s top sits `offsetPx` below the reader's top edge
	 * (negative: above it), or with "bottom" its bottom on the bottom edge. Real
	 * input, so it also ends the anchor hold an open or a jump leaves.
	 */
	wheelTargetTo: async (page: Page, target: Locator, edge: "top" | "bottom", offsetPx = 0) => {
		const box = await target.boundingBox();
		if (!box) throw new Error("Wheel target is not rendered");
		await wheelBoxTo(page, box, edge, offsetPx);
	},

	/** wheelTargetTo for the word whose text contains `text`. */
	wheelWordTo: async (page: Page, text: string, edge: "top" | "bottom", offsetPx = 0) =>
		wheelBoxTo(page, await wordBox(page, text), edge, offsetPx),

	/** A fixed wait for the list to finish re-measuring after a long move; prefer an event. */
	LIST_SETTLE_MS: 1500,

	/** The text is shown and whatever the open's placement scrolls has come to rest. */
	waitOpenSettled: async (page: Page) => {
		await reader.waitRevealed(page);
		await page.waitForTimeout(600);
	},

	/** Long enough for any settle racing a jump to have fired. */
	waitPastJumpGuard: async (page: Page) => {
		await page.waitForTimeout(1800);
	},

	openAppearance: async (page: Page) => {
		await page.getByRole("button", { name: "Appearance", exact: true }).click();
		await expect(page.locator(".appearance-popover-content")).toBeVisible();
	},

	openSearch: async (page: Page) => {
		await page.getByRole("button", { name: "More actions" }).click();
		await page.getByRole("menuitem", { name: "Search" }).click();
	},

	/** Contents is the first entry of the More menu. */
	openContents: async (page: Page) => {
		await page.getByRole("button", { name: "More actions" }).click();
		await page.getByRole("menuitem", { name: "Contents and annotations" }).click();
	},

	/** Browse mode starts from the annotations sheet, which closes on the way. */
	startBrowse: async (page: Page) => {
		await reader.openContents(page);
		await page.getByTestId("browse-toggle").click();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	},

	/** A narrow header row (see header-width.ts) folds Listen into More actions. */
	startListening: async (page: Page) => {
		const more = page.getByRole("button", { name: "More actions" });
		await expect(more).toBeVisible();
		const listen = page.getByRole("button", { name: "Listen", exact: true });
		if (await listen.isVisible()) {
			await listen.click();
			return;
		}
		await more.click();
		await page.getByRole("menuitem", { name: "Listen", exact: true }).click();
		// The closing menu's scroll lock still swallows wheel events.
		await expect(page.getByRole("menu")).toBeHidden();
	},

	/** The header's Stop listening, or its ⋯ item on a narrow header. */
	stopListening: async (page: Page) => {
		const stop = page.getByRole("button", { name: "Stop listening", exact: true });
		if (await stop.isVisible()) {
			await stop.click();
			return;
		}
		await page.getByRole("button", { name: "More actions" }).click();
		await page.getByRole("menuitem", { name: "Stop listening", exact: true }).click();
		await expect(page.getByRole("menu")).toBeHidden();
	},

	tocJumpToChapter: async (page: Page, label: string) => {
		await reader.openContents(page);
		await page.getByRole("button", { name: label }).click();
	},

	wheel: async (page: Page, deltaY: number) => {
		const box = await inScrollContainer(
			page,
			(container) => {
				const r = container.getBoundingClientRect();
				return { x: r.left, y: r.top, width: r.width, height: r.height };
			},
			null,
		);
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.wheel(0, deltaY);
	},

	/**
	 * Wheels and returns once the scroll reader has seen the scroll, well inside
	 * the 150ms scroll-end debounce: a move that has not settled yet.
	 */
	wheelUnsettled: async (page: Page, deltaY: number) => {
		await page.evaluate(() => {
			(window as unknown as { __e2e_scrolled: Promise<void> }).__e2e_scrolled = new Promise(
				(resolve) =>
					document.addEventListener("scroll", () => resolve(), { capture: true, once: true }),
			);
		});
		await reader.wheel(page, deltaY);
		await page.evaluate(
			() => (window as unknown as { __e2e_scrolled: Promise<void> }).__e2e_scrolled,
		);
	},

	/** Starts recording every scrollTop the scroll reader passes through. */
	recordScrolls: async (page: Page) =>
		inScrollContainer(
			page,
			(container) => {
				const log: number[] = [];
				(window as unknown as { __e2e_scrolls: number[] }).__e2e_scrolls = log;
				container.addEventListener("scroll", () => log.push(container.scrollTop));
			},
			null,
		),

	/** The scrollTops recorded since recordScrolls. */
	recordedScrolls: async (page: Page): Promise<number[]> =>
		page.evaluate(() => (window as unknown as { __e2e_scrolls?: number[] }).__e2e_scrolls ?? []),

	/** Scrolls the list from script, with no reader input: how the view's own scrolls move it. */
	scrollWithoutInput: async (page: Page, deltaY: number) =>
		inScrollContainer(
			page,
			(container, deltaY) => {
				container.scrollTop += deltaY;
			},
			deltaY,
		),

	/**
	 * Pixels from the scroll view's top edge down to the line holding `word`
	 * (negative: above the edge). Infinity when the word is not drawn.
	 */
	wordLineOffsetFromTop: async (page: Page, word: number): Promise<number> => {
		const box = await reader.boxOfWord(page, word);
		if (!box) return Number.POSITIVE_INFINITY;
		return inScrollContainer(
			page,
			(container, y) => y - container.getBoundingClientRect().top,
			box.y,
		);
	},

	browseBar: (page: Page): Locator => page.getByTestId("browse-bar"),

	/**
	 * Leaves through in-app back and waits until the unmount flush, if any, has
	 * committed. The URL changes before React unmounts the reader, so the wait is on
	 * the reader being gone, then on its pending position clearing. Returns the book id.
	 */
	leaveFlushed: async (page: Page): Promise<string> => {
		const bookId = reader.bookIdFromUrl(page);
		await page.goBack();
		await expect(page.locator(TEXT_HOST)).toHaveCount(0);
		await expect.poll(() => reader.getPendingPosition(page, bookId)).toBeNull();
		return bookId;
	},

	browseBack: async (page: Page) => {
		await page.getByTestId("browse-back").click();
	},

	readFromHere: async (page: Page) => {
		await page.getByTestId("browse-read-from-here").click();
	},

	/**
	 * Read from here, and wait for the save it commits. The save wait starts after
	 * the click: at a low frame rate under load, the click itself can take seconds.
	 */
	commitReadFromHere: async (page: Page): Promise<number> => {
		const from = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);
		await reader.readFromHere(page);
		const committed = await page.waitForFunction(
			(from) =>
				window.__lesefluss_e2e_saveLog?.slice(from).find((s) => s.source === "browse")?.word,
			from,
			{ timeout: 10_000 },
		);
		return (await committed.jsonValue()) as number;
	},

	/**
	 * Makes a chapter the reading position: a Contents pick browses there, and
	 * Read from here commits it. Returns the word its save committed.
	 */
	moveToChapter: async (page: Page, label: string): Promise<number> => {
		await reader.tocJumpToChapter(page, label);
		await expect(reader.browseBar(page)).toBeVisible();
		const committed = await reader.commitReadFromHere(page);
		await expect(reader.browseBar(page)).toBeHidden();
		return committed;
	},

	/** A chapter jump from the command palette browses, unlike a Contents pick. */
	browseToChapter: async (page: Page, label: string) => {
		const palette = page.getByTestId("command-palette");
		await page.keyboard.press("Control+k");
		await expect(palette).toBeVisible();
		await palette.getByRole("combobox").fill(label);
		await palette.getByRole("option", { name: `Go to: ${label}`, exact: true }).click();
		await expect(palette).toBeHidden();
	},

	/** Mouse-drag select from startText to endText; the long press is touch-only. */
	selectWords: async (page: Page, startText: string, endText: string) => {
		const startBox = await wordBox(page, startText);
		const endBox = await wordBox(page, endText);
		await mouseDragRange(
			page,
			{ x: startBox.x, y: startBox.y + startBox.height / 2 },
			{ x: endBox.x + endBox.width, y: endBox.y + endBox.height / 2 },
		);
	},

	/**
	 * Touch long-press on `startText`, then drag the finger to `endText` and
	 * lift. Real touch events through DevTools, so the reader's long-press
	 * timer, touchmove scroll block and drag-over-figure handling all run.
	 */
	touchLongPressSelect: async (page: Page, startText: string, endText: string) => {
		const start = centre(await wordBox(page, startText));
		const end = centre(await wordBox(page, endText));
		await touchLongPress(page, start, end);
	},

	/** Touch long-press at `from`, drag the finger to `to`, and lift. */
	touchLongPressBetween: async (page: Page, from: Point, to: Point) => {
		await touchLongPress(page, from, to);
	},

	/** Touch long-press at the centre of `target` without moving, then lift. */
	touchLongPressOn: async (page: Page, target: Locator) => {
		const point = await centreOf(target);
		await touchLongPress(page, point, point);
	},

	/** The floating selection toolbar; absent when nothing is selected. */
	selectionToolbar: (page: Page): Locator => page.getByRole("toolbar"),

	/** Save the live selection (yellow), then pick `color` from the swatches; returns its first word. */
	applyHighlight: async (page: Page, color: HighlightColor): Promise<number> => {
		await page.getByRole("button", { name: "Highlight", exact: true }).click();
		const swatch = page.getByRole("button", { name: `Highlight ${color}` });
		await expect(swatch).toBeVisible({ timeout: 5000 });
		if (color !== "yellow") await swatch.click();
		await bookWords(page);
		const painted = await page.waitForFunction(
			(name) => window.__e2eWords?.paintedWords(name)[0]?.[0],
			`lf-highlight-${color}`,
		);
		return (await painted.jsonValue()) as number;
	},

	expectHighlight: async (page: Page, wordPosition: number, color: HighlightColor) => {
		await bookWords(page);
		await page.waitForFunction(
			({ name, word }) =>
				window.__e2eWords?.paintedWords(name).some(([from, to]) => from <= word && word <= to),
			{ name: `lf-highlight-${color}`, word: wordPosition },
			{ timeout: 10_000 },
		);
	},

	/** Ends the live selection as Escape on the book does; its toolbar goes with it. */
	dismissSelection: async (page: Page) => {
		const toolbar = page.getByRole("toolbar");
		if ((await toolbar.count()) === 0) return;
		await page.locator(TEXT_HOST).dispatchEvent("keydown", { key: "Escape", bubbles: true });
		await expect(toolbar).toHaveCount(0);
	},

	expectNoHighlight: async (page: Page, wordPosition: number) => {
		// A word that is not drawn shows no highlight either; require it first.
		await expect
			.poll(() => reader.boxOfWord(page, wordPosition), { timeout: 10_000 })
			.not.toBeNull();
		await page.waitForFunction(
			(word) =>
				["yellow", "blue", "orange", "pink"].every(
					(c) =>
						!window.__e2eWords
							?.paintedWords(`lf-highlight-${c}`)
							.some(([from, to]) => from <= word && word <= to),
				),
			wordPosition,
			{ timeout: 10_000 },
		);
	},

	/** A tap on a saved highlight opens its actions (swatches, Note, Delete). */
	openHighlightEditor: async (page: Page, wordPosition: number) => {
		const box = await reader.boxOfWord(page, wordPosition);
		if (!box) throw new Error(`word ${wordPosition} is not drawn`);
		const at = centre(box);
		await page.mouse.click(at.x, at.y);
		await expect(page.getByRole("toolbar", { name: "Highlight" })).toBeVisible();
	},

	deleteHighlightFromEditor: async (page: Page) => {
		await page.getByRole("button", { name: "Delete", exact: true }).click();
	},

	setGlossaryLabelFromEditor: async (page: Page, label: string) => {
		const drawer = page.getByRole("dialog").filter({ hasText: "Glossary entry" });
		const labelBtn = drawer.locator("button.flex-1.truncate");
		await labelBtn.waitFor({ state: "visible" });
		// Call the element's native .click() inside the page; bypasses
		// Playwright viewport checks AND fires React's delegated onClick.
		await labelBtn.evaluate((el: HTMLElement) => el.click());
		const input = drawer.getByPlaceholder("Name");
		await input.fill(label);
		await input.blur();
	},

	deleteGlossaryFromEditor: async (page: Page) => {
		const drawer = page.getByRole("dialog").filter({ hasText: "Glossary entry" });
		const btn = drawer.getByRole("button", { name: "Delete entry" });
		await btn.waitFor({ state: "visible" });
		await btn.evaluate((el: HTMLElement) => el.click());
	},

	/** The note sheet's textarea, opened from the toolbar's Note action. */
	openHighlightNote: async (page: Page): Promise<Locator> => {
		await page.getByRole("button", { name: "Note", exact: true }).click();
		const ta = page.getByPlaceholder("Add a note to this highlight…");
		await expect(ta).toBeVisible();
		return ta;
	},

	setHighlightNoteFromEditor: async (page: Page, note: string) => {
		const ta = await reader.openHighlightNote(page);
		await ta.fill(note);
		// Done saves via a fire-and-forget `updateHighlightMutation.mutate(...)`;
		// the brief wait lets the IDB transaction flush before any subsequent
		// page.goto kills the JS context.
		await page.getByRole("button", { name: "Done" }).click();
		await page.waitForTimeout(150);
	},

	changeHighlightColorFromEditor: async (page: Page, color: HighlightColor) => {
		await page.getByRole("button", { name: `Highlight ${color}` }).click();
	},

	// ── Mode switching ───────────────────────────────────────────────────
	/** The header's switch, or its ⋯ entry when large text leaves the title no room. */
	toggleRsvp: async (page: Page) => {
		const name = /Switch to (RSVP|standard) reader/;
		const button = page.getByRole("button", { name });
		if (await button.isVisible()) return button.click();
		await page.getByRole("button", { name: "More actions" }).click();
		await page.getByRole("menuitem", { name }).click();
	},

	// ── RSVP playback ────────────────────────────────────────────────────
	/** Tap where the RSVP word sits to flip play/pause; a tap on a context word moves there instead. */
	rsvpTogglePlay: async (page: Page) => {
		const box = await page.locator(".rsvp-word-line").boundingBox();
		if (!box) return page.locator(".rsvp-display").click();
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	},

	rsvpIsPlaying: async (page: Page): Promise<boolean> => {
		const cls = (await page.locator(".rsvp-display").getAttribute("class")) ?? "";
		return !cls.includes("rsvp-display--paused");
	},

	rsvpCurrentWord: async (page: Page): Promise<string> => {
		const before = (await page.locator(".rsvp-before").textContent()) ?? "";
		const focal = (await page.locator(".rsvp-focal").textContent()) ?? "";
		const after = (await page.locator(".rsvp-after").textContent()) ?? "";
		return `${before}${focal}${after}`;
	},

	setPaginationStyle: async (page: Page, style: "scroll" | "page") => {
		const radio = page
			.locator(".appearance-popover-content")
			.getByRole("group", { name: "Layout", exact: true })
			.getByRole("radio", { name: style === "scroll" ? "Scroll" : "Page", exact: true });
		// Under full-suite load the menu or popover can miss the first click (LESE-147): retry the
		// whole open-and-pick instead of waiting out the test timeout on one click.
		let attempt = 0;
		await expect(async () => {
			if (!(await page.locator(".appearance-popover-content").isVisible())) {
				if (attempt++ > 0) await page.keyboard.press("Escape");
				await page
					.getByRole("button", { name: "Appearance", exact: true })
					.click({ timeout: 5000 });
				await expect(page.locator(".appearance-popover-content")).toBeVisible({ timeout: 3000 });
			}
			// On a wide window the switch sits in Aa's Layout view.
			const layoutRow = page.locator(
				".appearance-popover-content button[data-appearance-row=layout]",
			);
			if (await layoutRow.isVisible()) await layoutRow.click({ timeout: 3000 });
			await radio.click({ timeout: 3000 });
			await expect(radio).toHaveAttribute("aria-checked", "true", { timeout: 2000 });
		}).toPass({ timeout: 30_000 });
		await closeAppearancePopover(page);
		await expect(reader.text(page)).toHaveAttribute("data-layout", style, { timeout: 5000 });
		await expect(page.locator(`${TEXT_HOST} .lf-section`).first()).toBeAttached();
	},

	/**
	 * Read the saved word position from the dev-only window hook the reader
	 * publishes at the tail of every `savePosition()`. Throws if no save has
	 * happened yet so tests can't accidentally compare against an uninitialised
	 * sentinel.
	 */
	lastSavedWord: async (page: Page): Promise<number> => {
		const word = await page.evaluate(() => window.__lesefluss_e2e_save?.word ?? null);
		if (word === null) throw new Error("No save observed yet on __lesefluss_e2e_save");
		return word;
	},

	/** Waits for the session tracker's next poll, which credits (or not) the moves before it. */
	waitForTrackerTick: async (page: Page) => {
		const baseline = await page.evaluate(() => window.__lesefluss_e2e_session_ticks ?? 0);
		await page.waitForFunction(
			(prev) => (window.__lesefluss_e2e_session_ticks ?? 0) > prev,
			baseline,
			{ timeout: 10_000 },
		);
	},

	/**
	 * Wait for the next position save to commit. Reader sets a dev-only window
	 * hook (`__lesefluss_e2e_save`) at the tail of every `savePosition()` call,
	 * after `queries.updateBook(...)` has resolved. Polling this beats wall-
	 * clock sleeps because it observes the actual write rather than guessing.
	 */
	waitForNextSave: async (page: Page) => {
		const baseline = await page.evaluate(() => window.__lesefluss_e2e_save?.count ?? 0);
		await page.waitForFunction(
			(prev) => (window.__lesefluss_e2e_save?.count ?? 0) > prev,
			baseline,
			{ timeout: 10_000 },
		);
	},

	/** What the book's row holds: its position and its revision (updatedAt), read from the database. */
	savedRow: async (page: Page, bookId: string) => {
		const row = await page.evaluate((id) => window.__lesefluss_e2e_readBookRow?.(id), bookId);
		if (row === undefined) throw new Error("No __lesefluss_e2e_readBookRow hook");
		return row;
	},

	/**
	 * Position writes decided so far, counted before their async DB write: a check
	 * that nothing is saved counts these, so a slow commit can't land after it.
	 */
	saveRequestCount: async (page: Page): Promise<number> =>
		page.evaluate(() => window.__lesefluss_e2e_saveRequests ?? 0),

	/** Settles the view has reported (scrolls come to rest), saved or not. */
	settleCount: async (page: Page): Promise<number> =>
		page.evaluate(() => window.__lesefluss_e2e_settles ?? 0),

	/** Waits for a settle past `count`: a move has come to rest and its save, if any, is decided. */
	waitForSettleAbove: async (page: Page, count: number) => {
		await page.waitForFunction((count) => (window.__lesefluss_e2e_settles ?? 0) > count, count, {
			timeout: 10_000,
		});
	},

	/**
	 * Runs `move`, waits for the settle it causes, and checks that the settle asked
	 * for no save. A save is requested in the settle's own task; waiting for quiet
	 * also covers a second settle the move causes.
	 */
	expectSettledWithoutSave: async (page: Page, move: () => Promise<void>) => {
		const settles = await reader.settleCount(page);
		const requests = await reader.saveRequestCount(page);
		await move();
		await expect.poll(() => reader.settleCount(page)).toBeGreaterThan(settles);
		await reader.waitPositionQuiet(page);
		expect(await reader.saveRequestCount(page)).toBe(requests);
	},

	/**
	 * Runs `change` (a resize, a relayout: nothing that settles) and checks no
	 * position write is requested until settles have stayed quiet for `quietMs`.
	 */
	expectNoSaveDuring: async (page: Page, change: () => Promise<void>, quietMs = 1000) => {
		const requests = await reader.saveRequestCount(page);
		await change();
		await reader.waitPositionQuiet(page, quietMs);
		expect(await reader.saveRequestCount(page)).toBe(requests);
	},

	/**
	 * Waits until no settle has come for `quietMs` (past the 150ms scroll-end
	 * debounce) and every requested save has finished (landed, or dropped for a
	 * newer one), so a save count read next is a stable baseline.
	 */
	waitPositionQuiet: async (page: Page, quietMs = 400) => {
		let last = -1;
		await expect
			.poll(
				async () => {
					const settles = await reader.settleCount(page);
					const unchanged = settles === last;
					last = settles;
					return unchanged;
				},
				{ intervals: [quietMs] },
			)
			.toBe(true);
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						(window.__lesefluss_e2e_saveRequests ?? 0) - (window.__lesefluss_e2e_saveFinished ?? 0),
				),
			)
			.toBe(0);
	},

	/**
	 * Waits until the scroll reader's anchor hold is over, so scroll ends reach the
	 * settle path. Unset (no reader mounted yet) counts as idle; an unmount releases
	 * the hold, so a phase never carries over to the next book.
	 */
	waitHoldIdle: async (page: Page) => {
		await page.waitForFunction(() => (window.__lesefluss_e2e_hold ?? "idle") === "idle");
	},

	/** Monotonic count of position saves observed so far (0 before any save). */
	saveCount: async (page: Page): Promise<number> =>
		page.evaluate(() => window.__lesefluss_e2e_save?.count ?? 0),

	/**
	 * Wait for a save to land beyond `prevCount` within `timeoutMs`. Unlike
	 * `waitForNextSave`, the caller supplies the baseline and a tight timeout so
	 * a test can assert that a save fired in a bounded window (e.g. distinguishing
	 * a teardown flush from the next throttled autosave).
	 */
	waitForSaveAbove: async (page: Page, prevCount: number, timeoutMs: number) => {
		await page.waitForFunction(
			(prev) => (window.__lesefluss_e2e_save?.count ?? 0) > prev,
			prevCount,
			{ timeout: timeoutMs },
		);
	},

	// ── Durable-resume fallback (localStorage) ───────────────────────────
	// Drives src/services/pending-position.ts so a test can simulate an
	// orphaned (uncommitted) save and assert the mount reconcile.

	/** The current book id, parsed from the `/tabs/reader/<id>` route. */
	bookIdFromUrl: (page: Page): string => {
		const match = /\/tabs\/reader\/([^/?#]+)/.exec(page.url());
		if (!match) throw new Error(`Not on a reader route: ${page.url()}`);
		return decodeURIComponent(match[1]);
	},

	/**
	 * Plant a pending-position entry as if a teardown had left an uncommitted
	 * save. `atOffsetMs` is added to the browser's `Date.now()` so a positive
	 * value is newer than the row's lastRead (should recover) and a negative one
	 * is older (should be ignored).
	 */
	setPendingPosition: async (page: Page, bookId: string, word: number, atOffsetMs: number) => {
		await page.evaluate(
			({ key, word, atOffsetMs }) =>
				localStorage.setItem(key, JSON.stringify({ word, at: Date.now() + atOffsetMs })),
			{ key: pendingPositionKey(bookId), word, atOffsetMs },
		);
	},

	getPendingPosition: async (
		page: Page,
		bookId: string,
	): Promise<{ word: number; at: number } | null> =>
		page.evaluate((key) => {
			const raw = localStorage.getItem(key);
			return raw ? (JSON.parse(raw) as { word: number; at: number }) : null;
		}, pendingPositionKey(bookId)),

	// ── External hyperlinks ──────────────────────────────────────────────
	// `Browser.open` does not navigate in the Playwright web build, so taps are
	// asserted via the dev-only `__lesefluss_e2e_link_open` hook the reader
	// publishes (mirrors `__lesefluss_e2e_save`).

	/** The href of the most recently opened link. Throws if none opened yet. */
	lastLinkOpened: async (page: Page): Promise<string> => {
		const href = await page.evaluate(() => window.__lesefluss_e2e_link_open?.href ?? null);
		if (href === null) throw new Error("No link open observed yet");
		return href;
	},

	/** Wait for a link open (optionally matching `expectedHref`). */
	waitForLinkOpen: async (page: Page, expectedHref?: string) => {
		await page.waitForFunction(
			(expected) => {
				const hook = window.__lesefluss_e2e_link_open;
				return !!hook && (!expected || hook.href === expected);
			},
			expectedHref,
			{ timeout: 5000 },
		);
	},

	/**
	 * Word positions on the shown page, ordered by column (left page of a spread
	 * first), then top-left first.
	 */
	pageModeVisibleWords: async (page: Page): Promise<number[]> => {
		await bookWords(page);
		// A turn saves at once while the strip still slides; mid-slide the clip shows two half pages.
		return page.evaluate(async () => {
			const strip = document.querySelector(".lf-pages-clip > *");
			// A turn's save can land a frame before its slide starts.
			for (let frames = 0; frames < 2; frames++) {
				await new Promise(requestAnimationFrame);
				await Promise.all((strip?.getAnimations() ?? []).map((a) => a.finished.catch(() => {})));
			}
			if (!window.__e2eWords) throw new Error("the book-words hook is not installed");
			return window.__e2eWords.pageWords();
		});
	},

	/** The topmost-leftmost visible word position. Throws if the page is empty. */
	pageModeFirstVisibleWord: async (page: Page): Promise<number> => {
		const words = await reader.pageModeVisibleWords(page);
		const first = words[0];
		if (first === undefined) throw new Error("No visible word spans in page mode");
		return first;
	},

	/**
	 * Assert `word` is on the visible page, polling so an in-flight
	 * repagination (viewport resize, appearance change) settles first. Polling
	 * beats a fixed sleep here: nothing observable fires when the view
	 * re-anchors, so there is no event to wait on.
	 */
	expectWordVisibleInPage: async (page: Page, word: number, timeoutMs = 5000) => {
		await expect
			.poll(() => reader.pageModeVisibleWords(page), { timeout: timeoutMs })
			.toContain(word);
	},

	/** Locator for the expanded progress scrubber; the resting line is always shown. */
	progressBar: (page: Page): Locator =>
		page.getByTestId("labs-scrub-bar").and(page.locator(":not(.reader-progress-bar--resting)")),

	showProgressBar: async (page: Page) => reader.showLabsBar(page),

	/**
	 * The new reader's bar, which rests as a line until a tap on the book: a tap on blank
	 * space in scroll, so no word is saved, and in the middle third in page, so no page turns.
	 */
	showLabsBar: async (page: Page) => {
		const bar = page.getByTestId("labs-scrub-bar");
		if (!(await bar.evaluate((el) => el.classList.contains("reader-progress-bar--resting"))))
			return;
		const host = page.locator("[data-testid=labs-reader-text][data-layout]");
		const view = host.locator("[tabindex]").first();
		const box = await view.boundingBox();
		if (!box) throw new Error("no reader view");
		const isPage = (await host.getAttribute("data-layout")) === "page";
		await page.mouse.click(isPage ? box.x + box.width / 2 : box.x + 4, box.y + box.height / 2);
		await expect(bar).not.toHaveClass(/reader-progress-bar--resting/);
	},

	// ── Appearance popover steppers ──────────────────────────────────────

	/** Bump the reader font size one step up, via the appearance popover. */
	increaseFontSize: async (page: Page) => {
		await stepUpAppearance(page, "Text size");
	},

	/** The window keydown handler ignores events whose target is interactive,
	 *  and the appearance popover restores focus to its trigger button. */
	blurFocusedControl: async (page: Page) => {
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		});
	},

	/** Pages (or spreads) the current chunk paginates into, from the multicol container's width. */
	pageModePageCount: async (page: Page): Promise<number> =>
		page.evaluate(() => {
			const chunk = document.querySelector<HTMLElement>(".lf-pages-clip .lf-chunk:not([hidden])");
			if (!chunk) return 0;
			// The next page starts one column gap after this one's last column.
			const gap = Number.parseFloat(window.getComputedStyle(chunk).columnGap) || 0;
			return Math.ceil((chunk.scrollWidth + gap) / (chunk.clientWidth + gap));
		}),

	/**
	 * Turn `count` pages forward with the keyboard, waiting for each turn's
	 * position save so the next keypress isn't swallowed by the in-flight page
	 * transition.
	 */
	turnPages: async (page: Page, count: number) => {
		await reader.blurFocusedControl(page);
		for (let i = 0; i < count; i++) {
			const savePending = reader.waitForNextSave(page);
			await page.keyboard.press("ArrowRight");
			await savePending;
		}
	},
};

type Point = { x: number; y: number };

async function centreOf(target: Locator): Promise<Point> {
	const box = await target.boundingBox();
	if (!box) throw new Error("Target has no bounding box");
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Margin past the reader's long-press timer before the finger starts moving. */
const LONG_PRESS_MARGIN_MS = 150;
const TOUCH_DRAG_STEPS = 6;
const TOUCH_DRAG_STEP_MS = 40;

async function touchLongPress(page: Page, from: Point, to: Point): Promise<void> {
	const cdp = await page.context().newCDPSession(page);
	try {
		await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchStart",
			touchPoints: [{ x: from.x, y: from.y }],
		});
		await page.waitForTimeout(LONG_PRESS_MS + LONG_PRESS_MARGIN_MS);
		for (let i = 1; i <= TOUCH_DRAG_STEPS; i++) {
			const t = i / TOUCH_DRAG_STEPS;
			await cdp.send("Input.dispatchTouchEvent", {
				type: "touchMove",
				touchPoints: [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }],
			});
			await page.waitForTimeout(TOUCH_DRAG_STEP_MS);
		}
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	} finally {
		await cdp.detach().catch(() => {});
	}
}
