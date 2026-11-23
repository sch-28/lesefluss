import { type ElementHandle, expect, type Locator, type Page } from "@playwright/test";
import { LONG_PRESS_MS } from "../../src/pages/reader/long-press";
import { TOP_EDGE_SLACK_PX } from "../../src/pages/reader/top-edge";
import { pendingPositionKey } from "../../src/services/pending-position";

export type HighlightColor = "yellow" | "blue" | "orange" | "pink";

/**
 * Drag the mouse from `from` to `to` with a > 8px intermediate step so the
 * reader's `paragraph.tsx` onPointerDown handler routes the gesture into
 * `onWordMouseDragStart` (the desktop selection path).
 */
async function mouseDragRange(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
): Promise<void> {
	const startMid = { x: from.x + 2, y: from.y };
	const tripDrag = { x: from.x + 20, y: from.y };
	await page.mouse.move(startMid.x, startMid.y);
	await page.mouse.down();
	await page.mouse.move(tripDrag.x, tripDrag.y);
	await page.mouse.move(to.x - 2, to.y, { steps: 5 });
	await page.mouse.up();
}

/**
 * The scroll reader's scrolling element. Walks up from the text rather than
 * matching a class: a paragraph holding the goal divider overflows too, but
 * does not scroll, hence the overflow-y check.
 */
async function scrollContainer(page: Page): Promise<ElementHandle<HTMLElement>> {
	const handle = await page.evaluateHandle(() => {
		let el =
			document.querySelector("span[data-word], .reader-figure, .reader-heading")?.parentElement ??
			null;
		const scrolls = (e: HTMLElement) =>
			e.scrollHeight > e.clientHeight && ["auto", "scroll"].includes(getComputedStyle(e).overflowY);
		while (el && !scrolls(el)) el = el.parentElement;
		if (!el) throw new Error("No scrollable reader container");
		return el;
	});
	return handle as ElementHandle<HTMLElement>;
}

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
 * Reader page object. Hides DOM details (aria-labels, `data-word` attributes,
 * mouse-drag selection rules, the appearance popover layout) behind a
 * domain-shaped interface.
 *
 * Position is always in canonical Word position units (ADR-0002). Methods that
 * report a position return its numeric `data-word` value; spec code should not
 * read the attribute directly.
 */
export const reader = {
	expectLoaded: async (page: Page) => {
		await page.waitForURL(/\/tabs\/reader\//);
		await expect(page.locator("span[data-word]").first()).toBeVisible();
	},

	/**
	 * Locator for a word span by visible text. Returns the FIRST attached match;
	 * relies on the reader's virtual-list (virtua) only mounting on-screen
	 * paragraphs — off-screen duplicates of the same word never enter the DOM,
	 * so `.first()` is the visible one. If a future view drops virtualization,
	 * pass a scoped container instead.
	 */
	wordSpan: (page: Page, text: string): Locator =>
		page.locator("span[data-word]", { hasText: text }).first(),

	wordPositionOf: async (page: Page, text: string): Promise<number> => {
		return reader.wordPositionIn(reader.wordSpan(page, text));
	},

	/** Position of the word span `span` resolves to. */
	wordPositionIn: async (span: Locator): Promise<number> => {
		const attr = await span.getAttribute("data-word");
		if (!attr) throw new Error("No data-word attr on the given span");
		return Number.parseInt(attr, 10);
	},

	/** Position of the first word span inside `scope` (a paragraph, a figure's sibling). */
	firstWordPositionIn: async (scope: Locator): Promise<number> =>
		reader.wordPositionIn(scope.locator("span[data-word]").first()),

	/**
	 * The word the scroll reader treats as its position: the first span at or
	 * below the scroll container's top edge (with the reader's sub-pixel slack),
	 * the same rule `handleScrollEnd` applies on settle. Opening a book aligns
	 * the saved word here.
	 */
	scrollModeTopWord: async (page: Page): Promise<number> =>
		inScrollContainer(
			page,
			(container, slack) => {
				const cutoff = container.getBoundingClientRect().top - slack;
				const below = [...container.querySelectorAll<HTMLElement>("span[data-word]")]
					.map((s) => {
						const r = s.getBoundingClientRect();
						return { top: r.top, left: r.left, word: Number(s.dataset.word) };
					})
					.filter((s) => s.top >= cutoff)
					.sort((a, b) => a.top - b.top || a.left - b.left);
				return below[0]?.word ?? -1;
			},
			TOP_EDGE_SLACK_PX,
		),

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

	/** Waits for the scroll reader to reveal its text, which it does once the open has landed. */
	waitRevealed: async (page: Page) => {
		await page.waitForFunction(
			() => document.querySelector<HTMLElement>(".reader-scroll-content")?.style.opacity === "1",
		);
	},

	/**
	 * Wheels until `target`'s top sits `offsetPx` below the reader's top edge
	 * (negative: above it), or with "bottom" its bottom on the bottom edge. Real
	 * input, so it also ends the anchor hold an open or a jump leaves.
	 */
	wheelTargetTo: async (page: Page, target: Locator, edge: "top" | "bottom", offsetPx = 0) => {
		const box = await target.boundingBox();
		if (!box) throw new Error("Wheel target is not rendered");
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
	},

	/** A fixed wait for the list to finish re-measuring after a long move; prefer an event. */
	LIST_SETTLE_MS: 1500,

	/**
	 * The text is revealed and, for an open at the book's start, its 500ms cooldown
	 * (INIT_SETTLE_COOLDOWN_MS), which swallows scroll ends, is over. It does not
	 * wait out the anchor hold of an open that aligned a saved word; see waitHoldIdle.
	 */
	waitOpenSettled: async (page: Page) => {
		await reader.waitRevealed(page);
		// No event marks the cooldown's end; it is a fixed 500ms in scroll-view.tsx.
		await page.waitForTimeout(600);
	},

	/** Wait out `JUMP_SETTLE_GUARD_MS` (reader/index.tsx) plus a render-flush margin,
	 *  so any settle racing a jump has definitely tried to fire. */
	waitPastJumpGuard: async (page: Page) => {
		const JUMP_SETTLE_GUARD_MS = 1500;
		await page.waitForTimeout(JUMP_SETTLE_GUARD_MS + 300);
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
	 * Pixels from the scroll reader's top edge down to the line holding `word`
	 * (negative: above the edge), or to the heading it starts. Infinity when the
	 * word is not rendered.
	 */
	wordLineOffsetFromTop: async (page: Page, word: number): Promise<number> =>
		inScrollContainer(
			page,
			(container, word) => {
				const span = container.querySelector<HTMLElement>(
					`span[data-word="${word}"], [data-heading-word="${word}"]`,
				);
				if (!span) return Number.POSITIVE_INFINITY;
				return span.getBoundingClientRect().top - container.getBoundingClientRect().top;
			},
			word,
		),

	browseBar: (page: Page): Locator => page.getByTestId("browse-bar"),

	/**
	 * Leaves through in-app back and waits until the unmount flush, if any, has
	 * committed. The URL changes before React unmounts the reader, so the wait is on
	 * the reader being gone, then on its pending position clearing. Returns the book id.
	 */
	leaveFlushed: async (page: Page): Promise<string> => {
		const bookId = reader.bookIdFromUrl(page);
		await page.goBack();
		await expect(page.locator(".reader-scroll-content")).toHaveCount(0);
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
	 * A chapter picked from Contents becomes the reading position at once, without
	 * browsing. Returns the word its save committed.
	 */
	moveToChapter: async (page: Page, label: string): Promise<number> => {
		const from = await page.evaluate(() => window.__lesefluss_e2e_saveLog?.length ?? 0);
		await reader.tocJumpToChapter(page, label);
		const committed = await page.waitForFunction(
			(from) => window.__lesefluss_e2e_saveLog?.slice(from).find((s) => s.source === "jump")?.word,
			from,
			{ timeout: 10_000 },
		);
		await expect(reader.browseBar(page)).toBeHidden();
		return (await committed.jsonValue()) as number;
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

	/** Mouse-drag select from startText to endText. Mouse path bypasses the
	 *  touch long-press timer (paragraph.tsx: long-press is touch-only). */
	selectWords: async (page: Page, startText: string, endText: string) => {
		const startBox = await reader.wordSpan(page, startText).boundingBox();
		const endBox = await reader.wordSpan(page, endText).boundingBox();
		if (!startBox || !endBox) throw new Error("Could not locate word bounding boxes");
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
		const start = await centreOf(reader.wordSpan(page, startText));
		const end = await centreOf(reader.wordSpan(page, endText));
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

	/** Save the live selection, then pick `color` from the swatches that replace the actions. */
	applyHighlight: async (page: Page, color: HighlightColor): Promise<number> => {
		await page.getByRole("button", { name: "Highlight", exact: true }).click();
		const swatch = page.getByRole("button", { name: `Highlight ${color}` });
		await expect(swatch).toBeVisible({ timeout: 5000 });
		await swatch.click();
		const highlighted = page.locator(`span.word-highlight-${color}`).first();
		await expect(highlighted).toBeVisible();
		const attr = await highlighted.getAttribute("data-word");
		if (!attr) throw new Error("Highlighted span has no data-word");
		return Number.parseInt(attr, 10);
	},

	expectHighlight: async (page: Page, wordPosition: number, color: HighlightColor) => {
		await expect(
			page.locator(`span[data-word="${wordPosition}"].word-highlight-${color}`),
		).toBeVisible({ timeout: 10_000 });
	},

	/**
	 * Dismiss the selection toolbar that the apply-highlight flow leaves up. The
	 * toolbar has no close button: a tap on a word outside the selection dismisses
	 * it. Selection state must be cleared before another mouse-drag can route to
	 * `openHighlightEditor` instead of extending the live selection.
	 */
	dismissSelection: async (page: Page) => {
		const toolbar = page.getByRole("toolbar");
		if ((await toolbar.count()) === 0) return;
		await page.locator("span[data-word]:not(.word-selecting)").first().click();
		await expect(toolbar).toHaveCount(0);
	},

	expectNoHighlight: async (page: Page, wordPosition: number) => {
		const span = page.locator(`span[data-word="${wordPosition}"]`);
		// A negated matcher passes on a missing element; require the span first.
		await expect(span).toHaveCount(1, { timeout: 10_000 });
		await expect(span).not.toHaveClass(/word-highlight-/, { timeout: 10_000 });
	},

	/**
	 * Select an existing highlight (the toolbar's swatch/Note/Delete step) by
	 * starting a mouse-drag on the highlighted span. Reader's
	 * `handleWordMouseDragStart` short-circuits to `openHighlightEditor` when the
	 * underlying word is already in a highlight.
	 */
	openHighlightEditor: async (page: Page, wordPosition: number) => {
		const span = page.locator(`span[data-word="${wordPosition}"]`);
		const box = await span.boundingBox();
		if (!box) throw new Error(`No bounding box for word ${wordPosition}`);
		// Mouse-drag with a > 8px move so paragraph.tsx routes the gesture into
		// `handleWordMouseDragStart` → `openHighlightEditor` for existing
		// highlights. End point is on the same span so the drag stays inside.
		await mouseDragRange(
			page,
			{ x: box.x, y: box.y + box.height / 2 },
			{ x: box.x + 20, y: box.y + box.height / 2 },
		);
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
	toggleRsvp: async (page: Page) => {
		await page.getByRole("button", { name: /Switch to (RSVP|standard) reader/ }).click();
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
			await radio.click({ timeout: 3000 });
			await expect(radio).toHaveAttribute("aria-checked", "true", { timeout: 2000 });
		}).toPass({ timeout: 30_000 });
		await closeAppearancePopover(page);
		// Wait for the new view's word spans to re-mount; the prior ad-hoc 300ms
		// sleep raced this on slow CI.
		await expect(page.locator("span[data-word]").first()).toBeVisible({ timeout: 5000 });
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

	// ── Page mode (paginated view) ───────────────────────────────────────
	// Page mode keeps every word of the chunk mounted and shifts the visible
	// page with a translateX on a wrapper, so DOM order reveals nothing about
	// what the user can actually see. These helpers read geometry instead:
	// `.page-view`'s content box (its border box inset by its own horizontal
	// padding) is exactly the clip area one page (or two-page spread) occupies,
	// so a word is on the visible page iff the centre of its first client rect
	// falls inside it.

	/**
	 * Word positions currently visible on the page, ordered by column (left
	 * page of a spread first), then top-left first — the same ordering
	 * `page-view/measurements.ts` uses to pick the saved position on settle.
	 */
	pageModeVisibleWords: async (page: Page): Promise<number[]> =>
		page.evaluate(() => {
			const view = document.querySelector<HTMLElement>(".page-view");
			if (!view) return [];
			const box = view.getBoundingClientRect();
			const style = window.getComputedStyle(view);
			const left = box.left + Number.parseFloat(style.paddingLeft);
			const right = box.right - Number.parseFloat(style.paddingRight);
			const chunk = view.querySelector<HTMLElement>("[data-chunk-index]");
			const chunkStyle = chunk ? window.getComputedStyle(chunk) : null;
			const columns = Number.parseInt(chunkStyle?.columnCount ?? "", 10) || 1;
			const gap = Number.parseFloat(chunkStyle?.columnGap ?? "") || 0;
			const columnStride = (right - left + gap) / columns;
			const found: { word: number; column: number; top: number; left: number }[] = [];
			for (const span of view.querySelectorAll<HTMLElement>("span[data-word]")) {
				const rects = span.getClientRects();
				const r = rects.length > 0 ? rects[0] : span.getBoundingClientRect();
				const x = r.left + r.width / 2;
				const y = r.top + r.height / 2;
				if (x < left || x > right || y < box.top || y > box.bottom) continue;
				const word = Number.parseInt(span.dataset.word ?? "", 10);
				if (Number.isNaN(word) || word < 0) continue;
				found.push({
					word,
					column: Math.floor((x - left) / columnStride),
					top: r.top,
					left: r.left,
				});
			}
			found.sort((a, b) => a.column - b.column || a.top - b.top || a.left - b.left);
			return found.map((f) => f.word);
		}),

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

	/** Locator for the expanded progress scrubber; the collapsed resting line is always shown. */
	progressBar: (page: Page): Locator =>
		page.locator(".reader-progress-bar:not(.reader-progress-bar--collapsed)"),

	/** Scroll mode: a tap on blank reader space expands the bar; a word tap would move the position. */
	showProgressBar: async (page: Page) => {
		const box = await page.locator(".reader-scroll-content").boundingBox();
		if (!box) throw new Error("no scroll reader");
		await page.mouse.click(box.x + 4, box.y + box.height / 2);
		await expect(reader.progressBar(page)).toBeVisible();
	},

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
			const chunk = document.querySelector<HTMLElement>("[data-chunk-index]");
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
