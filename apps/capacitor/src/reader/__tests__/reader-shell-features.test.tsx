import {
	DEFAULT_SETTINGS,
	serializeBookMarkup,
	textOffset,
	timeLeftWpm,
	WordIndex,
} from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	markBookFinished: vi.fn(async () => true),
	markBookNotFinished: vi.fn(async () => {}),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
	getEntriesForBook: vi.fn(async () => []),
	getBookmarksByBook: vi.fn(async () => [] as unknown[]),
	parseChapters: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseLinkRanges: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseImageAnchors: (raw: string | null) => (raw ? JSON.parse(raw) : []),
}));
const appearance = vi.hoisted(() => ({
	font: { value: "sans", label: "Sans", name: "Sans", stack: "sans-serif" },
	fontChoices: [],
	paginationStyle: "scroll" as "scroll" | "page",
	pageTurnAnimation: true,
	fontSize: 18,
	margin: 16,
	columns: "auto" as "auto" | "1" | "2" | "3",
	textWidth: "medium" as "narrow" | "medium" | "wide" | "full",
	setPaginationStyle: vi.fn(),
	adjustFontSize: vi.fn(),
	volumeKeys: { enabled: false, invert: false },
	isEinkMode: false,
	readingRuler: { isOn: false, lines: 1 },
}));

const readerWidth = vi.hoisted(() => ({ px: 0 }));

vi.mock("@/hooks/use-media-query", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/hooks/use-media-query")>();
	// Touch, so ⋯ opens its sheet: happy-dom matches (pointer: fine).
	return {
		...original,
		useMediaQuery: (q: string) => {
			const matches = original.useMediaQuery(q);
			return q !== original.FINE_POINTER_QUERY && matches;
		},
	};
});
vi.mock("@/hooks/use-element-width", () => ({ useElementWidth: () => readerWidth.px }));
vi.mock("@/contexts/sync-context-value", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useSyncContext: () => ({ isLoggedIn: false }),
}));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light", customThemes: [], systemThemes: [] }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({
		title,
		right,
		columnWidth,
	}: {
		title: string;
		right?: React.ReactNode;
		columnWidth?: string;
	}) => (
		<header data-column={columnWidth}>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: vi.fn(async () => {}),
		onDevicePositionUpdate: () => () => {},
	}),
}));
vi.mock("@/pages/reader/reader-font", () => ({ loadReaderFont: async () => {} }));
vi.mock("@/hooks/use-appearance-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAppearanceSettings: () => appearance,
}));
vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));

const { default: ReaderShell } = await import("../shell/reader-shell");
const { allCommands } = await import("@/commands/registry");
const { dispatchCommandKey } = await import("@/commands/dispatcher");
const { readerColumnWidthPx } = await import("@/pages/reader/column-width");
const { minutesLeft } = await import("@/pages/reader/time-left");
const { formatReadingTime } = await import("@/utils/reading-time");

const paragraphs = Array.from({ length: 4 }, (_, p) =>
	Array.from({ length: 12 }, (_, w) => (w === 5 ? "needle" : `p${p}w${w}`)).join(" "),
);
const text = paragraphs.join("\n\n");
const starts = paragraphs.map((_, i) => paragraphs.slice(0, i).join("\n\n").length + (i ? 2 : 0));
const markup = serializeBookMarkup(
	markupOf({
		blocks: paragraphs.map((p, i) =>
			block("paragraph", { start: starts[i], end: starts[i] + p.length }),
		),
		chapters: [
			{ title: "One", start: textOffset(0) },
			{ title: "Two", start: textOffset(starts[2]) },
		],
	}),
);
let bookCounter = 0;
let bookId = "";

beforeEach(() => {
	bookId = `features-${++bookCounter}`;
	db.getBook.mockResolvedValue({
		id: bookId,
		title: "Four Paragraphs",
		wordPosition: 3,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
	});
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", readerFontSize: 18 });
	db.getBookmarksByBook.mockResolvedValue([]);
	db.getHighlightsByBook.mockResolvedValue([]);
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function openReady(): Promise<Rendered> {
	const r = await render(<ReaderShell id={bookId} />);
	for (let i = 0; i < 25; i++) await flush();
	return r;
}

const command = (id: string) => allCommands().find((c) => c.id === id);

async function search(query: string) {
	const input = document.querySelector<HTMLInputElement>("input[aria-label='Search in book']");
	if (!input) throw new Error("no search field");
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, query);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await flush();
}

/** An item's text without the shortcut chip the mouse menu shows beside it. */
const labelOf = (el: Element) =>
	[...el.querySelectorAll("kbd")]
		.reduce((text, kbd) => text.replace(kbd.textContent ?? "", ""), el.textContent ?? "")
		.trim();

/** Opens ⋯ (a sheet on touch) and returns its item. */
async function menuItem(r: Rendered, name: string) {
	const find = () => [...document.querySelectorAll("button")].find((b) => labelOf(b) === name);
	if (!find()) await click(r.getButton("More actions"));
	const item = find();
	if (!item) throw new Error(`No menu item named ${name}`);
	return item;
}

const hitStatus = (r: Rendered) =>
	r.container.querySelector("[role=toolbar][aria-label='Search hits']")?.textContent ?? null;

describe("the reader's features", () => {
	it("shows search, contents, appearance, bookmark and the progress bar once the book is ready", async () => {
		view = await openReady();
		for (const name of ["Appearance", "Bookmark"]) expect(view.getButton(name), name).toBeTruthy();
		expect(
			view.container.querySelector("[role=slider][aria-label='Reading progress']"),
		).not.toBeNull();
		for (const name of ["Search in book", "Contents and annotations"])
			expect(await menuItem(view, name), name).toBeTruthy();
	});

	it("shows the time left after the percent and the chapter's below it", async () => {
		const stored = await db.getBook();
		db.getBook.mockResolvedValue({ ...stored, wordCount: 48_000 });
		view = await openReady();
		const wpm = timeLeftWpm(undefined, bookId, "scroll", DEFAULT_SETTINGS.WPM);
		const left = minutesLeft(3, 48_000, [{ startWord: 0 }, { startWord: 24 }], 0, wpm);
		const label = view.container.querySelector(".reader-progress-label");
		expect(label?.querySelector("span")?.textContent).toBe(
			`6% · ${formatReadingTime(left.book)} left`,
		);
		expect(view.container.querySelector("[data-testid=reader-chapter-time]")?.textContent).toBe(
			`One · ${formatReadingTime(left.chapter ?? 0)} left`,
		);
	});

	/** What the header row shows itself, and what ⋯ holds. */
	async function reachable(r: Rendered) {
		const header = r.container.querySelector("header");
		const inHeader = [...(header?.querySelectorAll("button") ?? [])].map(
			(b) => b.getAttribute("aria-label") ?? "",
		);
		await click(r.getButton("More actions"));
		const inMenu = [...document.querySelectorAll("[data-testid=sheet] button")].map(labelOf);
		return { title: header?.querySelector("h1")?.textContent, inHeader, inMenu };
	}
	const ACTIONS = ["Appearance", "Switch to RSVP reader", "Bookmark", "Search in book"];
	const reached = (name: string, { inHeader, inMenu }: { inHeader: string[]; inMenu: string[] }) =>
		inHeader.includes(name) || inMenu.includes(name === "Bookmark" ? "Bookmark here" : name);

	it.each([
		[390, 32, ["Appearance", "More actions"]],
		[360, 16, ["Appearance", "Switch to RSVP reader", "More actions"]],
	])("at %ipx with %ipx text keeps the title and every action, the rest in ⋯ (LESE-236)", async (px, remPx, header) => {
		readerWidth.px = px;
		document.documentElement.style.fontSize = `${remPx}px`;
		try {
			view = await openReady();
			const row = await reachable(view);
			expect(row.title).toBe("Four Paragraphs");
			expect(row.inHeader).toEqual(header);
			for (const name of [...ACTIONS, "Contents and annotations"])
				expect(reached(name, row), name).toBe(true);
			for (const name of header.filter((n) => n !== "More actions"))
				expect(view.getButton(name).className, `${name}: 44px, as in the classic header`).toMatch(
					/\bsize-11\b/,
				);
		} finally {
			readerWidth.px = 0;
			document.documentElement.style.fontSize = "";
		}
	});

	it("keeps the header row and gives the text's room to the status while the book loads", async () => {
		db.getBookContent.mockReturnValue(new Promise(() => {}));
		view = await openReady();
		expect(view.container.querySelector("header h1")?.textContent).toBe("Four Paragraphs");
		expect(view.container.querySelector("[role=status]:not(.sr-only)")?.className).toContain(
			"flex-1",
		);
	});

	it("shows no Labs name in the header while the book row loads (LESE-255)", async () => {
		db.getBook.mockReturnValue(new Promise(() => {}));
		view = await openReady();
		expect(view.container.querySelector("header h1")?.textContent).toBe("");
	});

	it("puts the header and the full-width progress bar on the text column on a phone", async () => {
		readerWidth.px = 390;
		try {
			view = await openReady();
			const columnPx = `${readerColumnWidthPx(appearance.fontSize, appearance.margin)}px`;
			const bar = view.container.querySelector<HTMLElement>("[data-testid=reader-scrub-bar]");
			expect(
				bar
					?.closest<HTMLElement>("[style*='--reader-column']")
					?.style.getPropertyValue("--reader-column"),
			).toBe(columnPx);
			expect(bar?.style.width).toBe("100%");
			expect(view.container.querySelector("header")?.dataset.column).toBe(columnPx);
			expect(view.container.querySelector("[data-testid=reader-bottom-band]")).toBeNull();
			await click(view.getButton("Appearance"));
			expect(document.querySelector("[data-appearance-row=layout]")?.tagName).toBe("DIV");
		} finally {
			readerWidth.px = 0;
		}
	});

	for (const [columns, px] of [
		["2", 1280],
		["3", 1920],
	] as const)
		it(`shows no status line in ${columns} columns, where the bar never hides and already shows its facts (LESE-350)`, async () => {
			appearance.paginationStyle = "page";
			appearance.columns = columns;
			readerWidth.px = px;
			db.getSettings.mockResolvedValue({
				readerFontFamily: "sans",
				readerFontSize: 18,
				readerStatusLine: true,
				readerStatusItems: "percent",
			});
			try {
				view = await openReady();
				db.updateBook.mockClear();
				const line = () => view?.container.querySelector("[data-testid=reader-status-line]");
				expect(view.container.querySelector("[data-testid=reader-scrub-bar]")).not.toBeNull();
				expect(line(), "the open bar is the line in several columns").toBeNull();
			} finally {
				appearance.paginationStyle = "scroll";
				appearance.columns = "auto";
				readerWidth.px = 0;
			}
		});

	it("spans the header and the bars across a wide window, with the chapter left and progress in the centre (LESE-296)", async () => {
		appearance.paginationStyle = "page";
		readerWidth.px = 1280;
		try {
			view = await openReady();
			const bar = view.container.querySelector<HTMLElement>("[data-testid=reader-scrub-bar]");
			expect(
				bar
					?.closest<HTMLElement>("[style*='--reader-column']")
					?.style.getPropertyValue("--reader-column"),
			).toBe("1280px");
			expect(view.container.querySelector("header")?.dataset.column).toBe("1280px");
			const band = view.container.querySelector("[data-testid=reader-bottom-band]");
			expect(band?.querySelector(".reader-bottom-band-start")?.textContent).toContain("One");
			expect(band?.querySelector(".reader-bottom-band-center [role=slider]")).not.toBeNull();
			expect(band?.querySelector(".reader-bottom-band-end")?.textContent).toMatch(/%/);
			expect(
				bar?.classList.contains("reader-progress-bar--resting"),
				"two columns never rest",
			).toBe(false);
			expect(bar?.closest(".reader-nav-room"), "two columns keep the bar in the flow").toBeNull();
			await click(view.getButton("Appearance"));
			expect(
				document.querySelector("[data-appearance-row=layout]")?.tagName,
				"Aa's Layout row opens the Layout view",
			).toBe("BUTTON");
		} finally {
			appearance.paginationStyle = "scroll";
			readerWidth.px = 0;
		}
	});

	it("relays out on a Columns or Text width change and saves nothing (LESE-296)", async () => {
		appearance.paginationStyle = "page";
		readerWidth.px = 1280;
		try {
			view = await openReady();
			db.updateBook.mockClear();
			for (const change of [
				() => {
					appearance.columns = "1";
				},
				() => {
					appearance.textWidth = "full";
				},
				() => {
					appearance.columns = "auto";
					appearance.textWidth = "medium";
				},
			]) {
				change();
				await view.rerender(<ReaderShell id={bookId} />);
				for (let i = 0; i < 10; i++) await flush();
			}
			expect(db.updateBook).not.toHaveBeenCalled();
		} finally {
			appearance.paginationStyle = "scroll";
			appearance.columns = "auto";
			appearance.textWidth = "medium";
			readerWidth.px = 0;
		}
	});

	it("opens search from the palette, steps through the hits round both ends, and saves nothing", async () => {
		view = await openReady();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		const results = [
			...document.querySelectorAll("[data-testid=search-result]"),
		] as HTMLButtonElement[];
		expect(results).toHaveLength(4);
		await click(results[1]);
		expect(hitStatus(view)).toContain("Hit 2 of 4");
		expect(
			view.container
				.querySelector("[role=toolbar][aria-label='Search hits']")
				?.closest("[data-toast-clear]"),
			"LESE-255: a toast clears the hit bar",
		).not.toBeNull();
		await click(view.getButton("Next hit"));
		await click(view.getButton("Next hit"));
		await click(view.getButton("Next hit"));
		expect(hitStatus(view)).toContain("Hit 1 of 4");
		await click(view.getButton("Previous hit"));
		expect(hitStatus(view)).toContain("Hit 4 of 4");
		await click(view.getButton("Close search"));
		expect(hitStatus(view)).toBeNull();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("Next and Previous hit add no Earlier step; a jump from the list still does (LESE-416.1, D3)", async () => {
		view = await openReady();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(
			(
				document.querySelectorAll("[data-testid=search-result]") as NodeListOf<HTMLButtonElement>
			)[0],
		);
		await click(view.getButton("Next hit"));
		await click(view.getButton("Next hit"));
		for (let i = 0; i < 10; i++) await flush();
		expect(hitStatus(view)).toContain("Hit 3 of 4");
		expect(view.container.querySelector("[data-testid=browse-step-back]")).toBeNull();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(
			(
				document.querySelectorAll("[data-testid=search-result]") as NodeListOf<HTMLButtonElement>
			)[1],
		);
		for (let i = 0; i < 10; i++) await flush();
		expect(view.container.querySelector("[data-testid=browse-step-back]")).not.toBeNull();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("after a jump and Back to the saved place, names the hit at or after it and steps on from there (LESE-414.3)", async () => {
		db.getBook.mockResolvedValue({ ...(await db.getBook()), wordPosition: 20 });
		view = await openReady();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(
			(
				document.querySelectorAll("[data-testid=search-result]") as NodeListOf<HTMLButtonElement>
			)[0],
		);
		for (let i = 0; i < 10; i++) await flush();
		expect(hitStatus(view)).toContain("Hit 1 of 4");
		await click(view.getButton(/^Back to .*the saved place$/));
		for (let i = 0; i < 10; i++) await flush();
		expect(hitStatus(view), "the needles sit at words 5, 17, 29, 41; the place at 20").toContain(
			"Hit 3 of 4",
		);
		await click(view.getButton("Next hit"));
		expect(hitStatus(view), "Next shows the hit just past the place first").toContain("Hit 3 of 4");
		await click(view.getButton("Previous hit"));
		expect(hitStatus(view)).toContain("Hit 2 of 4");
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("Mark as finished while browsing at the end saves the end as the place and ends the browse (LESE-414.1)", async () => {
		view = await openReady();
		await click(await menuItem(view, "Contents and annotations"));
		const field = document.querySelector<HTMLInputElement>('input[aria-label="Go to percent"]');
		if (!field) throw new Error("no percent field");
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "100");
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			field.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		for (let i = 0; i < 10; i++) await flush();
		expect(view.getButton("Read here, save this place")).toBeTruthy();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
		await click(view.getButton("Mark as finished"));
		for (let i = 0; i < 10; i++) await flush();
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		await vi.waitFor(() =>
			expect(
				db.writeReaderPosition.mock.calls.length + db.updateBook.mock.calls.length,
				"the browsed end is saved as the place",
			).toBeGreaterThan(0),
		);
		const write = db.writeReaderPosition.mock.calls.at(-1) as unknown as
			| [string, { wordPosition: number }]
			| undefined;
		expect(write?.[1].wordPosition, "75% would be word 36; the end is past it").toBeGreaterThan(36);
		expect(view.queryButton("Read here, save this place"), "the browse ended").toBeNull();
	});

	it("closes the search hit bar on Escape", async () => {
		view = await openReady();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(
			(
				document.querySelectorAll("[data-testid=search-result]") as NodeListOf<HTMLButtonElement>
			)[1],
		);
		expect(hitStatus(view)).toContain("Hit 2 of 4");
		await act(async () => {
			dispatchCommandKey(new KeyboardEvent("keydown", { key: "Escape" }), allCommands());
		});
		expect(hitStatus(view)).toBeNull();
	});

	it("keeps the search toolbar and the bar in the flow while hits show, so no hit hides under them (LESE-247)", async () => {
		view = await openReady();
		const room = () =>
			view?.container.querySelector("[data-testid=reader-scrub-bar]")?.closest(".reader-nav-room");
		expect(room()).not.toBeNull();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(
			(
				document.querySelectorAll("[data-testid=search-result]") as NodeListOf<HTMLButtonElement>
			)[1],
		);
		expect(hitStatus(view)).toContain("Hit 2 of 4");
		expect(room(), "the text ends above the toolbar").toBeNull();
		const bar = view.container.querySelector("[data-testid=reader-scrub-bar]");
		expect(
			bar?.classList.contains("reader-progress-bar--resting"),
			"in the flow it stays open, so showing it reflows nothing",
		).toBe(false);
		await click(view.getButton("Close search"));
		expect(room()).not.toBeNull();
	});

	it("registers the reader's palette actions while the reader is open", async () => {
		view = await openReady();
		for (const id of [
			"reader.search",
			"reader.appearance",
			"reader.font-bigger",
			"reader.annotations",
			"reader.bookmark",
			"reader.layout",
			"reader.book-details",
		])
			expect(command(id), id).toBeTruthy();
		await act(async () => command("reader.font-bigger")?.run());
		expect(appearance.adjustFontSize).toHaveBeenCalledWith(2);
		await act(async () => command("reader.annotations")?.run());
		await flush();
		expect(document.body.textContent).toContain("Two");
		view.unmount();
		view = undefined;
		expect(command("reader.search")).toBeUndefined();
	});

	it("a pointer drag on the progress bar previews its target and, released, jumps there without saving", async () => {
		view = await openReady();
		const bar = view.container.querySelector<HTMLElement>("[data-testid=reader-scrub-bar]");
		if (!bar) throw new Error("no progress bar");
		bar.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 20 }) as DOMRect;
		bar.setPointerCapture = () => {};
		const pointer = (type: string, clientX: number) =>
			act(async () => {
				bar.dispatchEvent(
					new PointerEvent(type, { bubbles: true, pointerId: 1, buttons: 1, clientX, clientY: 10 }),
				);
			});
		expect(view.text()).not.toContain("p3w2");
		await pointer("pointerdown", 10);
		await pointer("pointermove", 50);
		await pointer("pointermove", 80);
		expect(view.text(), "the bubble shows the target's chapter").toContain("Two");
		await pointer("pointerup", 80);
		for (let i = 0; i < 10; i++) await flush();
		expect(view.text(), "released, the target's paragraph is shown").toContain("p3w2");
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("goes fullscreen and back through the browser's Fullscreen API, from the header and the palette, saving nothing", async () => {
		let element: Element | null = null;
		const change = (next: Element | null) => {
			element = next;
			document.dispatchEvent(new Event("fullscreenchange"));
			return Promise.resolve();
		};
		const request = vi.fn(() => change(document.documentElement));
		const api = {
			fullscreenEnabled: { value: true },
			fullscreenElement: { get: () => element },
			exitFullscreen: { value: () => change(null) },
		};
		for (const [key, descriptor] of Object.entries(api))
			Object.defineProperty(document, key, { configurable: true, ...descriptor });
		Object.defineProperty(document.documentElement, "requestFullscreen", {
			configurable: true,
			value: request,
		});
		try {
			view = await openReady();
			await click(await menuItem(view, "Fullscreen"));
			expect(request).toHaveBeenCalledTimes(1);
			expect(await menuItem(view, "Leave fullscreen")).toBeTruthy();
			expect(command("reader.fullscreen")?.title).toBe("Leave fullscreen");
			const header = () => view?.container.querySelector("[data-testid=fullscreen-header]");
			expect(header()?.className, "the header lies over the text, out of sight").toContain(
				"-translate-y-full",
			);
			await act(async () => {
				view?.container
					.querySelector("[data-testid=fullscreen-reveal-zone]")
					?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			});
			expect(header()?.className, "the top edge reveals it").not.toContain("-translate-y-full");
			await click(view.getButton(/^Leave fullscreen/));
			expect(element).toBeNull();
			expect(header()).toBeNull();
			await click(await menuItem(view, "Fullscreen"));
			await act(async () => command("reader.fullscreen")?.run());
			expect(element).toBeNull();
			expect(await menuItem(view, "Fullscreen")).toBeTruthy();
			await click(await menuItem(view, "Fullscreen"));
			const { consumeBackPress, hasOpenOverlay } = await import("@lesefluss/ui/overlay-back");
			expect(hasOpenOverlay(), "fullscreen is no overlay: the reading time counts").toBe(false);
			await act(async () =>
				expect(consumeBackPress(), "back leaves fullscreen (LESE-372)").toBe(true),
			);
			expect(element).toBeNull();
			expect(consumeBackPress(), "the next back leaves the book").toBe(false);
			expect(view.text(), "the view stays on the word").toContain("p0w3");
			expect(db.updateBook).not.toHaveBeenCalled();
		} finally {
			for (const key of Object.keys(api)) Reflect.deleteProperty(document, key);
			Reflect.deleteProperty(document.documentElement, "requestFullscreen");
		}
	});

	it("lays the reading ruler over the text as an overlay that neither moves nor saves the position (LESE-92.26)", async () => {
		appearance.readingRuler = { isOn: true, lines: 2 };
		try {
			view = await openReady();
			const band = document.querySelector(".lf-reader > .lf-ruler");
			expect(band?.getAttribute("aria-hidden")).toBe("true");
			expect(band?.closest(".lf-section")).toBeNull();
			for (let i = 0; i < 10; i++) await flush();
			expect(db.updateBook).not.toHaveBeenCalled();
		} finally {
			appearance.readingRuler = { isOn: false, lines: 1 };
		}
	});

	it("shows a bookmark as a tick on the progress bar and lists it in the contents sheet", async () => {
		db.getBookmarksByBook.mockResolvedValue([
			{ id: "b1", bookId: "x", word: 30, label: "Marked", createdAt: 1, updatedAt: 1 },
		]);
		view = await openReady();
		expect(view.container.querySelectorAll(".reader-bookmark-tick")).toHaveLength(1);
		expect(view.text()).not.toContain("p2w6");
		await click(await menuItem(view, "Contents and annotations"));
		await click(view.getButton(/^Bookmarks/));
		const row = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Marked"),
		);
		if (!row) throw new Error("no bookmark row");
		await click(row);
		for (let i = 0; i < 10; i++) await flush();
		expect(view.text(), "opening the bookmark shows its chapter").toContain("p2w6");
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("opens a glossary entry from the annotations sheet, and its first-mention jump previews without saving", async () => {
		db.getEntriesForBook.mockResolvedValue([
			{
				id: "g1",
				bookId,
				label: "p2w6",
				notes: null,
				color: "#c33",
				hideMarker: false,
				createdAt: 1,
				updatedAt: 1,
			},
		] as never);
		view = await openReady();
		expect(view.text()).not.toContain("p2w6");
		await click(await menuItem(view, "Contents and annotations"));
		await click(view.getButton(/^Glossary/));
		const row = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("p2w6"),
		);
		if (!row) throw new Error("no glossary row");
		await click(row);
		expect(document.body.textContent).toContain("Glossary entry");
		expect(view.queryButton("Add glossary entry"), "the sheet closed").toBeNull();
		await click(view.getButton("Jump to first mention"));
		for (let i = 0; i < 10; i++) await flush();
		expect(view.text(), "the jump shows the first mention").toContain("p2w6");
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("goes to a typed percent from the contents sheet as a preview, the saved place kept until Read here", async () => {
		view = await openReady();
		expect(view.text()).not.toContain("p3w0");
		await click(await menuItem(view, "Contents and annotations"));
		const field = document.querySelector<HTMLInputElement>('input[aria-label="Go to percent"]');
		if (!field) throw new Error("no percent field");
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "75");
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			field.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		for (let i = 0; i < 10; i++) await flush();
		expect(view.text(), "75% of 48 words is p3w0").toContain("p3w0");
		expect(view.getButton("Read here, save this place")).toBeTruthy();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("finds a note in the book search with the text hits, and opens its highlight as a preview kept until Read here", async () => {
		db.getHighlightsByBook.mockResolvedValue([
			{
				id: "h1",
				bookId,
				startWord: 36,
				startCharInWord: 0,
				endWord: 37,
				endCharInWord: 0,
				color: "yellow",
				text: "p3w0 p3w1",
				note: "another needle",
				createdAt: 1,
				updatedAt: 1,
			},
		] as never);
		view = await openReady();
		expect(view.text()).not.toContain("p3w0");
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		const chips = [...document.querySelectorAll("[data-slot=filter-chip]")].map(
			(c) => c.textContent,
		);
		expect(chips).toEqual(["All5", "Text4", "Highlights and notes1"]);
		await click(view.getButton(/^Highlights and notes/));
		const rows = [...document.querySelectorAll<HTMLButtonElement>("[data-testid=search-result]")];
		expect(rows.map((r) => r.dataset.kind)).toEqual(["highlight"]);
		await click(rows[0] as HTMLButtonElement);
		for (let i = 0; i < 10; i++) await flush();
		expect(view.text(), "the highlight's word is on screen").toContain("p3w0");
		expect(view.getButton("Read here, save this place")).toBeTruthy();
		expect(hitStatus(view), "a highlight is no text hit").toBeNull();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("LESE-412.2 ac-2: opening a highlight or note hit closes an earlier text-hit bar", async () => {
		db.getHighlightsByBook.mockResolvedValue([
			{
				id: "h1",
				bookId,
				startWord: 36,
				startCharInWord: 0,
				endWord: 37,
				endCharInWord: 0,
				color: "yellow",
				text: "p3w0 p3w1",
				note: "another needle",
				createdAt: 1,
				updatedAt: 1,
			},
		] as never);
		view = await openReady();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		const textHit = document.querySelector<HTMLButtonElement>(
			"[data-testid=search-result][data-kind=text]",
		);
		await click(textHit as HTMLButtonElement);
		expect(hitStatus(view)).toContain("Hit 1 of 4");
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(view.getButton(/^Highlights and notes/));
		const highlight = document.querySelector<HTMLButtonElement>(
			"[data-testid=search-result][data-kind=highlight]",
		);
		await click(highlight as HTMLButtonElement);
		for (let i = 0; i < 10; i++) await flush();
		expect(view.text()).toContain("p3w0");
		expect(hitStatus(view), "the text hits' bar is gone").toBeNull();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("gives the focus back to the book after a jump from search or contents, so the keys page it (LESE-255)", async () => {
		db.getBookmarksByBook.mockResolvedValue([
			{ id: "b1", bookId: "x", word: 30, label: "Marked", createdAt: 1, updatedAt: 1 },
		]);
		db.getEntriesForBook.mockResolvedValue([
			{ id: "g1", bookId, label: "p2w6", notes: null, color: "#c33", hideMarker: false },
		] as never);
		view = await openReady();
		const viewport = view.container.querySelector<HTMLElement>("[tabindex]");
		const settle = async () => {
			for (let i = 0; i < 10; i++) await flush();
		};
		// As after a pick from ⋯, whose menu hands the focus back to its trigger.
		const fromMenu = () => view?.getButton("More actions").focus();
		fromMenu();
		await act(async () => command("reader.search")?.run());
		await flush();
		await search("needle");
		await click(
			(
				document.querySelectorAll("[data-testid=search-result]") as NodeListOf<HTMLButtonElement>
			)[1],
		);
		await settle();
		expect(document.activeElement, "after a search hit").toBe(viewport);
		await click(await menuItem(view, "Contents and annotations"));
		fromMenu();
		await click(view.getButton(/^Bookmarks/));
		const row = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Marked"),
		);
		await click(row as HTMLButtonElement);
		await settle();
		expect(document.activeElement, "after a bookmark jump").toBe(viewport);
		await click(await menuItem(view, "Contents and annotations"));
		fromMenu();
		await click(view.getButton(/^Glossary/));
		const entry = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("p2w6"),
		);
		await click(entry as HTMLButtonElement);
		await click(view.getButton("Jump to first mention"));
		await settle();
		expect(document.activeElement, "after a glossary mention jump").toBe(viewport);
	});

	it("adds a glossary entry from the annotations sheet as a draft in the entry sheet", async () => {
		view = await openReady();
		await click(await menuItem(view, "Contents and annotations"));
		await click(view.getButton(/^Glossary/));
		expect(
			view.getButton("Add glossary entry").classList.contains("fixed"),
			"the empty state's own Add",
		).toBe(false);
		await click(view.getButton("Add glossary entry"));
		expect(document.body.textContent).toContain("Glossary entry");
		expect(view.queryButton("Add glossary entry"), "the sheet closed").toBeNull();
	});
});
