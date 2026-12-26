import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatPercent } from "@/utils/format-percent";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";
import { footnoteOf } from "../shell/book-anchors";
import { wordPercent } from "../shell/browse-strip";
import { BROWSE_STRIP_PX } from "../shell/browse-strip-inset";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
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
	setPaginationStyle: vi.fn(),
	adjustFontSize: vi.fn(),
	volumeKeys: { enabled: false, invert: false },
	isEinkMode: false,
}));
const themeState = vi.hoisted(() => ({ theme: "light" }));
const openLink = vi.hoisted(() => vi.fn());
const goBack = vi.hoisted(() => vi.fn());

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: false }) }));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => themeState,
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title, onBack }: { title: string; onBack?: () => void }) => (
		<>
			<h1>{title}</h1>
			<button type="button" onClick={onBack}>
				Back
			</button>
		</>
	),
}));
vi.mock("@/components/app-shell/go-back", () => ({ goBack }));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
	useNavigate: () => vi.fn(),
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
vi.mock("@/utils/open-link", () => ({ openLink }));
const scrollLayouts = vi.hoisted(() => ({ insets: [] as ((() => number) | undefined)[] }));
vi.mock("../layouts/scroll-layout", async (importOriginal) => {
	const original = await importOriginal<typeof import("../layouts/scroll-layout")>();
	return {
		...original,
		createScrollLayout: (...args: Parameters<typeof original.createScrollLayout>) => {
			scrollLayouts.insets.push(args[1]?.jumpInsetPx);
			return original.createScrollLayout(...args);
		},
	};
});

const { default: ReaderShell } = await import("../shell/reader-shell");
const { consumeBackPress } = await import("@lesefluss/ui/overlay-back");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");

const words = (p: number, n: number) => Array.from({ length: n }, (_, w) => `p${p}w${w}`).join(" ");
const intro = `Noted ${words(0, 20)} see`;
const middle = words(1, 400);
const target = words(2, 20);
const note = "The note's own text.";
const text = [intro, middle, target, note].join("\n\n");
const middleStart = intro.length + 2;
const targetStart = middleStart + middle.length + 2;
const noteStart = targetStart + target.length + 2;
const markup = serializeBookMarkup(
	markupOf({
		blocks: [
			block("paragraph", { start: 0, end: intro.length }),
			block("paragraph", { start: middleStart, end: middle.length + middleStart }),
			block("paragraph", { start: targetStart, end: targetStart + target.length }),
			block(
				"generic",
				{ start: noteStart, end: text.length },
				{
					children: [
						block("footnote", { start: noteStart, end: text.length }, { id: "n1", label: "1" }),
					],
				},
			),
		],
		marks: [
			{ type: "footnoteRef", id: "n1", start: 0, end: 5 },
			{ type: "link", href: "https://example.org/", start: middleStart, end: middleStart + 4 },
			{
				type: "internalLink",
				target: textOffset(targetStart),
				start: intro.length - 3,
				end: intro.length,
			},
		],
	}),
);
const index = WordIndex.build(text);
// ASCII text: the byte offset is the char offset.
const targetWord = index.wordAtOrAfter(targetStart);

let bookCounter = 0;
let bookId = "";
const startWord = 5;

beforeEach(() => {
	bookId = `anchors-${++bookCounter}`;
	db.getBook.mockResolvedValue({
		id: bookId,
		title: "Notes",
		wordPosition: startWord,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
		chapterIndex: null,
	});
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", readerFontSize: 18 });
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function openReady(at?: number): Promise<Rendered> {
	const r = await render(<ReaderShell id={bookId} at={at} />);
	for (let i = 0; i < 25; i++) await flush();
	return r;
}

const controller = () =>
	peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.controller;
const saved = () => db.updateBook.mock.calls.length + db.writeReaderPosition.mock.calls.length;
const anchor = (r: Rendered, selector: string) => {
	const el = r.container.querySelector<HTMLAnchorElement>(selector);
	if (!el) throw new Error(`no ${selector}`);
	return el;
};

describe("footnotes and in-book links", () => {
	it("opens a tapped footnote reference's note over the text and moves nothing", async () => {
		view = await openReady();
		await click(anchor(view, "a.lf-footnote-ref[data-footnote-ref=n1]"));
		const popup = document.querySelector("[data-testid=reader-footnote]");
		expect(popup?.textContent).toContain("Note 1");
		expect(popup?.textContent).toContain(note);
		expect(controller()?.word()).toBe(startWord);
		expect(controller()?.browseAnchor()).toBeNull();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await flush();
		expect(document.querySelector("[data-testid=reader-footnote]")).toBeNull();
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
		expect(openLink).not.toHaveBeenCalled();
	});

	it("LESE-9.1: opened at a search result's word, it browses there once and keeps the saved word", async () => {
		view = await openReady(targetWord);
		expect(controller()?.kept().word).toBe(targetWord);
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
		expect(view.getButton("Read here, save this place")).toBeTruthy();
		await view.rerender(<ReaderShell id={bookId} />);
		for (let i = 0; i < 5; i++) await flush();
		expect(controller()?.kept().word).toBe(targetWord);
		expect(saved()).toBe(0);
		await click(view.getButton(/^Back to/));
		for (let i = 0; i < 5; i++) await flush();
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("follows an in-book link as a browse jump, and Back returns to the kept word unsaved", async () => {
		view = await openReady();
		const jump = vi.spyOn(controller() as NonNullable<ReturnType<typeof controller>>, "jump");
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		expect(jump).toHaveBeenCalledWith(targetWord);
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
		expect(openLink).not.toHaveBeenCalled();
		await click(view.getButton(/^Back to/));
		for (let i = 0; i < 5; i++) await flush();
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("browses with a strip under the header that lies over the text in a box of no height, and adds no row below the progress bar (LESE-277)", async () => {
		view = await openReady();
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		const back = view.getButton(/^Back to \d+%, the saved place$/);
		const strip = back.closest("[data-browse-strip]") as HTMLElement;
		expect(strip.getAttribute("aria-label")).toBe("Browsing, position not saved");
		expect(strip.querySelector(".reader-browse-strip-label .max-sm\\:hidden")?.textContent).toBe(
			"Browsing · not saved",
		);
		expect(
			strip.querySelector(".reader-browse-strip-label .sm\\:hidden")?.textContent,
			"a phone names the state as the header does, leaving room for the step words (LESE-416.1)",
		).toBe("Browsing");
		expect(view.getButton("Read here, save this place").textContent).toBe("Read here");
		const text = view.container.querySelector("[data-testid=reader-text]") as HTMLElement;
		expect(text.contains(strip), "not in the text's flow").toBe(false);
		expect(
			strip.parentElement?.classList.contains("h-0"),
			"a box of no height: no line moves",
		).toBe(true);
		const header = view.container.querySelector("h1") as HTMLElement;
		expect(header.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(strip.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(view.container.querySelector(".reader-browse-bar"), "no bottom pill").toBeNull();
		const bar = view.container.querySelector("[data-testid=reader-scrub-bar]") as HTMLElement;
		const below = [...view.container.querySelectorAll("button")].filter(
			(b) => bar.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING && !bar.contains(b),
		);
		expect(below).toEqual([]);
	});

	it("in Page view browsing names itself in the header and puts its row on the bottom bar, over no line (LESE-338)", async () => {
		appearance.paginationStyle = "page";
		try {
			view = await openReady();
			await click(anchor(view, "a.lf-link[data-target]"));
			for (let i = 0; i < 5; i++) await flush();
			expect(view.container.querySelector("[data-browse-strip]")).toBeNull();
			const row = view.container.querySelector("[data-testid=browse-bar]") as HTMLElement;
			expect(row.contains(view.getButton(/^Back to \d+%/))).toBe(true);
			expect(row.parentElement?.dataset.testid, "the row lies inside the bar it covers").toBe(
				"reader-scrub-bar",
			);
			expect(view.container.querySelector("h1")?.textContent).toBe("Browsing · not saved");
			await click(view.getButton(/^Back to \d+%/));
			for (let i = 0; i < 5; i++) await flush();
			expect(view.container.querySelector("[data-testid=browse-bar]")).toBeNull();
			expect(view.container.querySelector("h1")?.textContent).toBe("Notes");
		} finally {
			appearance.paginationStyle = "scroll";
		}
	});

	it("I6d: a jump while browsing lands below the strip by the strip's own height, and only while browsing", async () => {
		const css = readFileSync(join(import.meta.dirname, "../../theme/monochrome.css"), "utf8");
		const rule = css.slice(css.indexOf(".reader-browse-strip {"));
		expect(rule.slice(0, rule.indexOf("}"))).toContain(`height: ${BROWSE_STRIP_PX}px;`);
		view = await openReady();
		const wired = scrollLayouts.insets.at(-1);
		if (!wired) throw new Error("the reader's scroll layout got no jump inset");
		const inset = wired;
		expect(inset(), "reading: no strip").toBe(0);
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		expect(inset()).toBe(BROWSE_STRIP_PX);
		await click(view.getButton("Read here, save this place"));
		for (let i = 0; i < 5; i++) await flush();
		expect(inset()).toBe(0);
	});

	it("Read from here after a link jump saves the jumped-to spot", async () => {
		view = await openReady();
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		await click(view.getButton("Read here, save this place"));
		for (let i = 0; i < 5; i++) await flush();
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.word()).toBe(targetWord);
		await vi.waitFor(() => expect(saved()).toBeGreaterThan(0));
	});
});

describe("book-text links by keyboard and by an assistive click (LESE-92.10)", () => {
	const enter = async (el: HTMLElement) => {
		el.focus();
		await act(async () => {
			el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		for (let i = 0; i < 5; i++) await flush();
	};

	it("Enter on a focused in-book link jumps there as a tap does, and saves nothing", async () => {
		view = await openReady();
		const link = anchor(view, "a.lf-link[data-target]");
		expect(link.tabIndex).toBe(0);
		await enter(link);
		expect(document.activeElement).toBe(link);
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("Enter on a focused footnote reference opens its note, and saves nothing", async () => {
		view = await openReady();
		await enter(anchor(view, "a.lf-footnote-ref[data-footnote-ref=n1]"));
		expect(document.querySelector("[data-testid=reader-footnote]")?.textContent).toContain(note);
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("closing the note puts the focus back on the reference that opened it (LESE-246 ac-4)", async () => {
		view = await openReady();
		const ref = anchor(view, "a.lf-footnote-ref[data-footnote-ref=n1]");
		await enter(ref);
		const popup = document.querySelector("[data-testid=reader-footnote]");
		expect(popup?.contains(document.activeElement)).toBe(true);
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		for (let i = 0; i < 5; i++) await flush();
		expect(document.querySelector("[data-testid=reader-footnote]")).toBeNull();
		expect(document.activeElement).toBe(ref);
		expect(saved()).toBe(0);
	});

	it("closing the note focuses the book view when the reference is gone", async () => {
		view = await openReady();
		const ref = anchor(view, "a.lf-footnote-ref[data-footnote-ref=n1]");
		await enter(ref);
		const viewport = view.container.querySelector<HTMLElement>("[tabindex]");
		ref.remove();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		for (let i = 0; i < 5; i++) await flush();
		expect(document.activeElement).toBe(viewport);
	});

	it("a click with no pointer first, as TalkBack sends, opens a web link outside and saves nothing", async () => {
		view = await openReady();
		const link = anchor(view, "a.lf-link[href]");
		await act(async () => link.click());
		for (let i = 0; i < 5; i++) await flush();
		expect(openLink).toHaveBeenCalledWith("https://example.org/");
		expect(
			document.querySelector("[role=status][aria-live=polite]"),
			"the announcer",
		).not.toBeNull();
		expect(controller()?.word()).toBe(startWord);
		expect(controller()?.browseAnchor()).toBeNull();
		expect(saved()).toBe(0);
	});
});

describe("I12e: leaving the book while browsing (LESE-277)", () => {
	const dialog = () => document.querySelector<HTMLElement>("[data-testid=leave-browse-dialog]");
	const dialogButton = (name: string) => {
		const button = [...(dialog()?.querySelectorAll("button") ?? [])].find(
			(b) => b.textContent === name,
		);
		if (!button) throw new Error(`no dialog button ${name}`);
		return button;
	};
	async function browsing() {
		view = await openReady();
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
		return view;
	}

	it("outside browsing, header back leaves at once", async () => {
		view = await openReady();
		await click(view.getButton("Back"));
		expect(dialog()).toBeNull();
		expect(goBack).toHaveBeenCalledTimes(1);
	});

	it("header back asks with only a title and three buttons; a tap outside closes it and keeps browsing, saving nothing", async () => {
		await browsing();
		await click(view?.getButton("Back") as HTMLElement);
		const browsed = formatPercent(wordPercent(targetWord, index.wordCount));
		expect(dialog()?.querySelector("h2")?.textContent).toBe("You're browsing");
		expect(dialog()?.querySelector("p")).toBeNull();
		expect([...(dialog()?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
			"Stay in the book",
			`Save ${browsed}`,
			"Keep 1%",
		]);
		const overlay = document.querySelector<HTMLElement>("[data-slot=dialog-overlay]");
		if (!overlay) throw new Error("no dialog overlay");
		await act(async () => {
			overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		await flush();
		expect(dialog()).toBeNull();
		expect(goBack).not.toHaveBeenCalled();
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("Stay in the book closes the question and keeps browsing, saving nothing (LESE-372)", async () => {
		await browsing();
		await click(view?.getButton("Back") as HTMLElement);
		await click(dialogButton("Stay in the book"));
		await flush();
		expect(dialog()).toBeNull();
		expect(goBack).not.toHaveBeenCalled();
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("Keep leaves with the saved place as it was", async () => {
		await browsing();
		await click(view?.getButton("Back") as HTMLElement);
		await click(dialogButton("Keep 1%"));
		expect(goBack).toHaveBeenCalledWith(expect.anything(), "/tabs/library");
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("Save saves the browsed spot, then leaves", async () => {
		await browsing();
		await click(view?.getButton("Back") as HTMLElement);
		await click(dialogButton(`Save ${formatPercent(wordPercent(targetWord, index.wordCount))}`));
		for (let i = 0; i < 5; i++) await flush();
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.word()).toBe(targetWord);
		const writes = [
			...db.writeReaderPosition.mock.calls,
			...db.updateBook.mock.calls,
		] as unknown as [string, { wordPosition?: number }][];
		expect(writes.map(([, row]) => row.wordPosition).at(-1)).toBe(targetWord);
		expect(goBack).toHaveBeenCalledTimes(1);
	});

	it("Android back asks too; a second back closes the dialog and stays", async () => {
		await browsing();
		await act(async () => {
			expect(consumeBackPress()).toBe(true);
		});
		expect(dialog()).not.toBeNull();
		await act(async () => {
			expect(consumeBackPress()).toBe(true);
		});
		await flush();
		expect(dialog()).toBeNull();
		expect(goBack).not.toHaveBeenCalled();
		expect(controller()?.browseAnchor()?.word).toBe(startWord);
	});
});

describe("a theme change while reading (LESE-298.5)", () => {
	it.each([
		"scroll",
		"page",
	] as const)("in %s view keeps the same reader, word and page, and saves nothing", async (style) => {
		appearance.paginationStyle = style;
		try {
			view = await openReady();
			const shell = view.container.querySelector("[data-testid=reader-shell]");
			const word = controller()?.word();
			expect(word).toBeTypeOf("number");
			const before = saved();
			for (const theme of ["dark", "sepia", "high-contrast", "light"]) {
				themeState.theme = theme;
				await view.rerender(<ReaderShell id={bookId} />);
				for (let i = 0; i < 5; i++) await flush();
				expect(view.container.querySelector("[data-testid=reader-shell]"), theme).toBe(shell);
				expect(controller()?.word(), theme).toBe(word);
			}
			expect(saved()).toBe(before);
		} finally {
			appearance.paginationStyle = "scroll";
			themeState.theme = "light";
		}
	});
});

describe("footnoteOf", () => {
	it("finds a nested note by id and nothing for an unknown id", () => {
		const blocks = markupOf({
			blocks: [
				block(
					"aside",
					{ start: 0, end: 10 },
					{ children: [block("footnote", { start: 0, end: 10 }, { id: "deep" })] },
				),
			],
		}).blocks;
		expect(footnoteOf(blocks, "deep")?.start).toBe(0);
		expect(footnoteOf(blocks, "other")).toBeNull();
	});
});
