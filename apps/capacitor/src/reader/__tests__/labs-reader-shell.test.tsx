import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	addHighlight: vi.fn(async () => {}),
	parseChapters: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseLinkRanges: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseImageAnchors: (raw: string | null) => (raw ? JSON.parse(raw) : []),
}));
const font = vi.hoisted(() => ({ resolve: () => {}, load: vi.fn() }));
const appearance = vi.hoisted(() => ({
	paginationStyle: "scroll" as "scroll" | "page",
	pageTurnAnimation: true,
	fontSize: 18,
	margin: 16,
	columns: "auto",
	textWidth: "medium",
	setPaginationStyle: vi.fn(),
	adjustFontSize: vi.fn(),
	volumeKeys: { enabled: false, invert: false },
	isEinkMode: false,
	showActiveWordUnderline: true,
}));
const sync = vi.hoisted(() => ({ isSyncing: false }));

vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: false, isSyncing: sync.isSyncing }),
}));
vi.mock("@/pages/reader/dictionary-modal", () => ({
	default: ({ word }: { word: string | null }) =>
		word ? <output data-testid="dictionary">{word}</output> : null,
}));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: vi.fn(async () => {}),
		onDevicePositionUpdate: () => () => {},
	}),
}));
vi.mock("@/pages/reader/reader-font", () => ({ loadReaderFont: font.load }));
vi.mock("@/hooks/use-appearance-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAppearanceSettings: () => appearance,
}));

const input = vi.hoisted(() => ({
	handlers: [] as { wordTap?: (word: number) => void; tap?: (x: number) => void }[],
	books: [] as import("../input/attach-input").BookInput[],
}));
vi.mock("../input/attach-input", async (importOriginal) => {
	const real = await importOriginal<typeof import("../input/attach-input")>();
	return {
		...real,
		attachInput: (...args: Parameters<typeof real.attachInput>) => {
			input.handlers.push(args[2]);
			const book = real.attachInput(...args);
			input.books.push(book);
			return book;
		},
	};
});

const upgrade = vi.hoisted(() => ({ wants: vi.fn(() => false), run: vi.fn(async () => {}) }));
vi.mock("@/services/book-upgrade", async (importOriginal) => ({
	...(await importOriginal<object>()),
	wantsUpgradeOnOpen: upgrade.wants,
	upgradeOnOpen: upgrade.run,
}));

const { default: LabsReaderShell } = await import("../shell/labs-reader-shell");
const { UPGRADE_DELAY_MS } = await import("@/pages/reader/use-upgrade-on-open");
const { allCommands } = await import("@/commands/registry");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");
const { isBookTextHeld } = await import("@/services/book-text-holds");

const one = "Chapter one opens here.";
const two = "Chapter two goes on.";
const text = `${one}\n\n${two}`;
const markup = serializeBookMarkup(
	markupOf({
		blocks: [
			block("paragraph", { start: 0, end: one.length }),
			block("paragraph", { start: one.length + 2, end: text.length }),
		],
		chapters: [
			{ title: "One", start: textOffset(0) },
			{ title: "Two", start: textOffset(one.length + 2) },
		],
	}),
);
let bookCounter = 0;
let bookId = "";

beforeEach(() => {
	bookId = `book-${++bookCounter}`;
	db.getBook.mockResolvedValue({
		id: bookId,
		title: "Two Chapters",
		wordPosition: 5,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
	});
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", readerFontSize: 18 });
	appearance.paginationStyle = "scroll";
	appearance.showActiveWordUnderline = true;
	sync.isSyncing = false;
	font.load.mockImplementation(
		() =>
			new Promise<void>((resolve) => {
				font.resolve = resolve;
			}),
	);
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function settle(r: Rendered) {
	for (let i = 0; i < 20; i++) await flush();
	return r;
}

/** Selects words as a long press and a handle drag would. */
const selectWords = async (r: Rendered, start: number, end: number) => {
	await act(async () => void input.books.at(-1)?.select({ start, end }));
	await settle(r);
};
const sectionEl = (r: Rendered) => r.container.querySelector<HTMLElement>(".lf-section");

async function openReady(): Promise<Rendered> {
	const r = await settle(await render(<LabsReaderShell id={bookId} />));
	font.resolve();
	return settle(r);
}

const layoutOf = (r: Rendered) =>
	r.container.querySelector<HTMLElement>("[data-testid=labs-reader-text]")?.dataset.layout;

describe("the labs reader shell", () => {
	it("waits for the reader font, then shows the section holding the stored word", async () => {
		const r = await settle(await render(<LabsReaderShell id={bookId} />));
		view = r;
		expect(font.load).toHaveBeenCalledWith("sans");
		expect(sectionEl(r)).toBeNull();

		font.resolve();
		await settle(r);
		expect(layoutOf(r)).toBe("scroll");
		expect(sectionEl(r)?.textContent).toBe(two);
		expect(r.text()).not.toContain("Chapter one");
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("N13b: holds the book's text while open, so a content swap waits until the reader closes", async () => {
		const opened = await openReady();
		expect(isBookTextHeld(bookId)).toBe(true);
		opened.unmount();
		expect(isBookTextHeld(bookId)).toBe(false);
	});

	it("runs the upgrade steps a while after an old-format book opens, as the classic reader does", async () => {
		upgrade.wants.mockReturnValue(true);
		const timers = vi.spyOn(globalThis, "setTimeout");
		view = await openReady();
		expect(upgrade.wants).toHaveBeenCalledWith(
			expect.objectContaining({ id: bookId }),
			expect.objectContaining({ content: text }),
		);
		const call = timers.mock.calls.find(([, delay]) => delay === UPGRADE_DELAY_MS);
		expect(upgrade.run).not.toHaveBeenCalled();
		(call?.[0] as () => void)();
		expect(upgrade.run).toHaveBeenCalledWith(
			{ id: bookId, filePath: null },
			expect.any(AbortSignal),
		);
		timers.mockRestore();
		upgrade.wants.mockReturnValue(false);
	});

	it("keeps the renderer and its DOM across an unmount and remount", async () => {
		const first = await openReady();
		const node = sectionEl(first);
		first.unmount();

		view = await settle(await render(<LabsReaderShell id={bookId} />));
		font.resolve();
		await settle(view);
		expect(sectionEl(view)).toBe(node);
		expect(
			peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.renderer.renderCount,
		).toBe(1);
	});

	it("L6: a leave reads the open scroll while the book is still in the page", async () => {
		const r = await openReady();
		const node = sectionEl(r);
		const session = peekReaderSession(sessionKey(bookId, 1, text.length, markup.length));
		const inPage: boolean[] = [];
		if (session)
			vi.spyOn(session.controller, "flush").mockImplementation(async () => {
				inPage.push(Boolean(node?.isConnected));
				return true;
			});
		r.unmount();
		expect(inPage[0]).toBe(true);
	});

	it("keeps the renderer when the new mount attaches before the old one cleans up", async () => {
		const first = await openReady();
		const node = sectionEl(first);

		view = await settle(await render(<LabsReaderShell id={bookId} />));
		font.resolve();
		await settle(view);
		first.unmount();
		await settle(view);
		expect(view.container.contains(node ?? null)).toBe(true);
		expect(
			peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.renderer.renderCount,
		).toBe(1);
	});

	it("lays the book out in pages when the reader is set to pages", async () => {
		appearance.paginationStyle = "page";
		view = await openReady();
		expect(layoutOf(view)).toBe("page");
		expect(view.container.querySelector(".lf-pages .lf-chunk")?.textContent).toBe(two);
		await act(async () =>
			allCommands()
				.find((c) => c.id === "reader.layout")
				?.run(),
		);
		expect(appearance.setPaginationStyle).toHaveBeenCalledWith("scroll");
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("gives the book text the focus, so keys page it at once", async () => {
		view = await openReady();
		expect(document.activeElement).toBe(view.container.querySelector(".lf-scroll"));
	});

	it("starts the toolbar afresh when the selection moves to other words", async () => {
		view = await openReady();
		const toolbar = () => (view as Rendered).container.querySelector("[role=toolbar]");
		await selectWords(view, 4, 5);
		expect(toolbar()?.getAttribute("aria-label")).toBe("Selection");
		await click(view.getButton("Highlight"));
		expect(toolbar()?.getAttribute("aria-label")).toBe("Highlight");
		await selectWords(view, 6, 6);
		expect(toolbar()?.getAttribute("aria-label")).toBe("Selection");
	});

	it("LESE-274: draws its own selection with two handles, and never the browser's", async () => {
		view = await openReady();
		await selectWords(view, 4, 5);
		expect(document.getSelection()?.isCollapsed ?? true).toBe(true);
		expect(view.container.querySelector("[data-testid=selection-handle-start]")).not.toBeNull();
		expect(view.container.querySelector("[data-testid=selection-handle-end]")).not.toBeNull();
	});

	it("re-places the selection toolbar when a resize moves the text, also after the relayout (LESE-255)", async () => {
		const line = new DOMRect(20, 300, 120, 24);
		const rects = vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([line] as never);
		const host = vi
			.spyOn(HTMLElement.prototype, "getBoundingClientRect")
			.mockReturnValue(new DOMRect(0, 0, 1000, 1000));
		view = await openReady();
		await selectWords(view, 4, 5);
		const toolbar = view.container.querySelector<HTMLElement>(".selection-toolbar");
		if (!toolbar) throw new Error("no toolbar");
		const before = toolbar.style.top;
		expect(before).not.toBe("");
		try {
			// A rotation reflows the text: the selected line now sits lower.
			rects.mockReturnValue([new DOMRect(20, 500, 120, 24)] as never);
			await act(async () => window.dispatchEvent(new Event("resize")));
			expect(toolbar.style.top).not.toBe(before);
			const atResize = toolbar.style.top;
			// Page layout re-pages after the resize event, by transform, with no scroll to follow.
			rects.mockReturnValue([new DOMRect(20, 700, 120, 24)] as never);
			await act(async () => {
				await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
				await new Promise((r) => requestAnimationFrame(r));
			});
			expect(toolbar.style.top, "placed again once the relayout ran").not.toBe(atResize);
		} finally {
			rects.mockRestore();
			host.mockRestore();
		}
	});

	it("keeps the palette's RSVP switch off while words are selected, as the classic reader does", async () => {
		view = await openReady();
		const toggle = () => allCommands().find((c) => c.id === "reader.rsvp-toggle");
		expect(toggle()?.when?.()).toBe(true);
		await selectWords(view, 4, 5);
		expect(view.container.querySelector("[role=toolbar]")).not.toBeNull();
		expect(toggle()?.when?.()).toBe(false);
	});

	it("LESE-274: a sheet that opens over the book ends the selection and its toolbar", async () => {
		view = await openReady();
		await selectWords(view, 4, 5);
		expect(view.container.querySelector("[data-selection-bar]")).not.toBeNull();
		await act(async () =>
			allCommands()
				.find((c) => c.id === "reader.search")
				?.run(),
		);
		await settle(view);
		expect(input.books.at(-1)?.selection()).toBeNull();
		expect(view.container.querySelector("[data-selection-bar]")).toBeNull();
	});

	it("LESE-274: the note opens focused over the kept selection, and the toolbar is back once it closes", async () => {
		view = await openReady();
		await selectWords(view, 4, 5);
		await click(view.getButton("Note"));
		const textarea = () => document.querySelector<HTMLTextAreaElement>("textarea[aria-label=Note]");
		expect(textarea()).not.toBeNull();
		expect(document.activeElement).toBe(textarea());
		const bar = () => view?.container.querySelector("[data-selection-bar]");
		expect(bar()?.classList.contains("invisible")).toBe(true);
		const done = [...document.querySelectorAll("button")].find((b) => b.textContent === "Done");
		await click(done as HTMLButtonElement);
		await settle(view);
		expect(bar()?.classList.contains("invisible")).toBe(false);
		expect(view.container.querySelector("[role=toolbar]")?.getAttribute("aria-label")).toBe(
			"Highlight",
		);
	});

	it("says so when the book has no text", async () => {
		db.getBookContent.mockResolvedValue({ bookId, content: "", markup: null });
		view = await openReady();
		expect(view.text()).toContain("This book has no text to show.");
		expect(view.queryButton("Use the classic reader")).toBeNull();
	});

	it("says the book is gone, with the way back to the library, as the classic reader does", async () => {
		db.getBook.mockResolvedValue(undefined);
		view = await openReady();
		expect(view.text()).toContain("Book not found");
		expect(view.text()).toContain("This book is no longer in your library.");
		expect(view.text()).toContain("Back to library");
	});

	it("while a sync runs or the row still loads, a missing book is not called gone yet", async () => {
		db.getBook.mockResolvedValue(undefined);
		sync.isSyncing = true;
		view = await openReady();
		expect(view.text()).not.toContain("Book not found");
		view.unmount();
		sync.isSyncing = false;
		db.getBook.mockReturnValue(new Promise(() => {}));
		view = await openReady();
		expect(view.text()).not.toContain("Book not found");
	});

	it("opens on the reader's skeleton, not a Loading line, with no way to the classic reader (LESE-275)", async () => {
		db.getBookContent.mockReturnValue(new Promise(() => {}));
		const timers = vi.spyOn(globalThis, "setTimeout");
		view = await openReady();
		// The retired slow-open escape showed its classic-reader button after 4 s.
		const late = timers.mock.calls.filter(
			([, delay]) => (delay ?? 0) >= 4000 && (delay ?? 0) <= 10_000,
		);
		timers.mockRestore();
		await act(async () => {
			for (const [run] of late) (run as () => void)();
		});
		await settle(view);
		const status = [...view.container.querySelectorAll<HTMLElement>("[role=status]")].find(
			(el) => el.textContent === "Opening the book",
		);
		expect(
			status?.style.getPropertyValue("--reader-column"),
			"the skeleton sits on the text's column",
		).toMatch(/^\d+px$/);
		expect(view.text()).not.toContain("Loading");
		expect(view.queryButton("Use the classic reader")).toBeNull();
	});

	it("says the text failed to load, not that there is none, when the load fails", async () => {
		db.getBookContent.mockRejectedValue(new Error("db closed"));
		view = await openReady();
		expect(view.text()).toContain("This book's text could not be loaded.");
		expect(view.text()).not.toContain("no text to show");
	});
});

describe("a word tap", () => {
	it("I5: in scroll mode reaches the controller's tap, which keeps the view where it is; page mode has none", async () => {
		input.handlers.length = 0;
		view = await openReady();
		const session = peekReaderSession(sessionKey(bookId, 1, text.length, markup.length));
		const tapWord = vi.spyOn(
			session?.controller as NonNullable<typeof session>["controller"],
			"tapWord",
		);
		await act(async () => input.handlers.at(-1)?.wordTap?.(2));
		expect(tapWord).toHaveBeenCalledWith(2);

		view.unmount();
		appearance.paginationStyle = "page";
		view = await openReady();
		expect(input.handlers.at(-1)?.wordTap).toBeUndefined();
	});
});

describe("a second tap on the same word", () => {
	const looked = (r: Rendered) =>
		r.container.querySelector("[data-testid=dictionary]")?.textContent;

	it("opens the dictionary on the real controller and saves nothing more", async () => {
		input.handlers.length = 0;
		view = await openReady();
		await act(async () => input.handlers.at(-1)?.wordTap?.(2));
		await settle(view);
		const saves = db.writeReaderPosition.mock.calls.length;
		expect(looked(view)).toBeUndefined();
		await act(async () => input.handlers.at(-1)?.wordTap?.(2));
		expect(looked(view)).toBe("opens");
		expect(db.writeReaderPosition.mock.calls.length).toBe(saves);
	});
});

describe("the 'underline active word' setting", () => {
	it("turns the word underline off on the text, as on the classic reader", async () => {
		view = await openReady();
		const host = () => view?.container.querySelector<HTMLElement>("[data-testid=labs-reader-text]");
		expect(host()?.dataset.activeUnderline).toBeUndefined();
		view.unmount();
		appearance.showActiveWordUnderline = false;
		view = await openReady();
		expect(host()?.dataset.activeUnderline).toBe("off");
	});
});

describe("the progress bar", () => {
	const isResting = (r: Rendered) =>
		r.container
			.querySelector("[data-testid=labs-scrub-bar]")
			?.classList.contains("reader-progress-bar--resting");
	const tap = (x: number) => act(() => input.handlers.at(-1)?.tap?.(x));

	it("LESE-245: rests as a line until a tap on the book, a word tap too, shows it in scroll mode", async () => {
		view = await openReady();
		expect(isResting(view)).toBe(true);
		const bar = view.container.querySelector("[data-testid=labs-scrub-bar]");
		expect(
			bar?.getAttribute("aria-hidden"),
			"a screen reader still reads the bar at rest",
		).toBeNull();
		expect(bar?.querySelector("[role=slider]")?.getAttribute("aria-valuenow")).not.toBeNull();
		expect(bar?.querySelector(".reader-progress-label")?.textContent).toMatch(/%/);
		expect(bar?.hasAttribute("data-toast-clear"), "a toast may lie over the resting line").toBe(
			false,
		);
		tap(5);
		expect(isResting(view)).toBe(false);
		expect(bar?.hasAttribute("data-toast-clear"), "LESE-255: a toast clears the shown bar").toBe(
			true,
		);
		tap(5);
		expect(isResting(view), "a second scroll tap keeps it shown, as in the classic reader").toBe(
			false,
		);
	});

	it("LESE-247: lies over the text, which keeps the room down to the line whether the bar shows or not", async () => {
		view = await openReady();
		const layout = () => {
			const bar = view?.container.querySelector("[data-testid=labs-scrub-bar]");
			const room = bar?.closest(".reader-nav-room");
			return {
				textInRoom: !!room?.querySelector("[data-testid=labs-reader-text]"),
				overlay: bar?.closest(".absolute.bottom-0")?.parentElement === room,
				roomClass: room?.className,
			};
		};
		await settle(view);
		db.writeReaderPosition.mockClear();
		const rest = layout();
		expect(rest).toMatchObject({ textInRoom: true, overlay: true });
		tap(5);
		expect(isResting(view)).toBe(false);
		expect(layout(), "showing the bar changes no layout").toEqual(rest);
		await settle(view);
		expect(db.writeReaderPosition, "showing the bar saves nothing").not.toHaveBeenCalled();
		await act(async () =>
			allCommands()
				.find((c) => c.id === "reader.rsvp-toggle")
				?.run(),
		);
		await flush();
		expect(isResting(view), "RSVP keeps the bar open in the flow").toBe(false);
		expect(layout().roomClass, "no room over the text in RSVP").toBeUndefined();
	});

	it("LESE-245: in page mode the middle third toggles it and saves nothing; the side thirds leave it", async () => {
		appearance.paginationStyle = "page";
		view = await openReady();
		const pages = view.container.querySelector<HTMLElement>(".lf-pages");
		if (!pages) throw new Error("no page view");
		vi.spyOn(pages, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 600));
		db.updateBook.mockClear();
		db.writeReaderPosition.mockClear();
		tap(10);
		tap(290);
		expect(isResting(view)).toBe(true);
		tap(150);
		expect(isResting(view)).toBe(false);
		tap(150);
		expect(isResting(view)).toBe(true);
		const bar = view.container.querySelector<HTMLElement>("[data-testid=labs-scrub-bar]");
		if (!bar) throw new Error("no progress bar");
		bar.setPointerCapture = () => {};
		for (const type of ["pointerdown", "pointerup"])
			act(() => {
				bar.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 5 }));
			});
		expect(isResting(view), "a tap on the resting strip shows it, never a dead band").toBe(false);
		await settle(view);
		expect(db.updateBook).not.toHaveBeenCalled();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});
});

describe("the status line (LESE-285)", () => {
	for (const style of ["scroll", "page"] as const)
		it(`in ${style} mode reads the open book while it polls and saves nothing`, async () => {
			appearance.paginationStyle = style;
			db.getSettings.mockResolvedValue({
				readerFontFamily: "sans",
				readerFontSize: 18,
				readerStatusLine: true,
				readerStatusItems: "page,percent,chapterTitle",
			});
			view = await openReady();
			db.updateBook.mockClear();
			db.writeReaderPosition.mockClear();
			await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
			await settle(view);
			const line = view.container.querySelector(
				".reader-nav-room [data-testid=reader-status-line]",
			);
			expect(line?.textContent).toContain("Two");
			expect(sectionEl(view)?.textContent).toBe(two);
			expect(db.updateBook).not.toHaveBeenCalled();
			expect(db.writeReaderPosition).not.toHaveBeenCalled();
		});
});

describe("the reading surface focus ring", () => {
	it("marks the book's view when Tab brings the focus back to it, and not on a tap", async () => {
		view = await openReady();
		const surface = view.container.querySelector<HTMLElement>(".lf-scroll");
		if (!surface) throw new Error("no reading surface");
		const button = view.container.appendChild(document.createElement("button"));
		button.focus();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
		surface.focus();
		expect(surface.hasAttribute("data-tab-focus")).toBe(true);

		document.dispatchEvent(new Event("pointerdown"));
		expect(surface.hasAttribute("data-tab-focus")).toBe(false);
	});
});
