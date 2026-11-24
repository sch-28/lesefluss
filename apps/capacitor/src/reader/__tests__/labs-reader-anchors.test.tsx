import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";
import { footnoteOf } from "../shell/book-anchors";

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
	paginationStyle: "scroll" as "scroll" | "page",
	pageTurnAnimation: true,
	fontSize: 18,
	margin: 16,
	setPaginationStyle: vi.fn(),
	adjustFontSize: vi.fn(),
	volumeKeys: { enabled: false, invert: false },
	isEinkMode: false,
}));
const openLink = vi.hoisted(() => vi.fn());

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: false }) }));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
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

const { default: LabsReaderShell } = await import("../shell/labs-reader-shell");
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

async function openReady(): Promise<Rendered> {
	const r = await render(<LabsReaderShell id={bookId} />);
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

describe("footnotes and in-book links on the new reader", () => {
	it("opens a tapped footnote reference's note over the text and moves nothing", async () => {
		view = await openReady();
		await click(anchor(view, "a.lf-footnote-ref[data-footnote-ref=n1]"));
		const popup = document.querySelector("[data-testid=labs-footnote]");
		expect(popup?.textContent).toContain("Note 1");
		expect(popup?.textContent).toContain(note);
		expect(controller()?.word()).toBe(startWord);
		expect(controller()?.browseAnchor()).toBeNull();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await flush();
		expect(document.querySelector("[data-testid=labs-footnote]")).toBeNull();
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
		expect(openLink).not.toHaveBeenCalled();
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

	it("browses with the bar laid over the progress label, off the text, and adds no row below the progress bar (LESE-236, LESE-242)", async () => {
		view = await openReady();
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		const back = view.getButton(/^Back to/);
		const textArea = view.container.querySelector("[data-testid=labs-reader-text]")?.parentElement;
		expect(textArea?.contains(back), "not over the page's lines").toBe(false);
		const bar = view.container.querySelector("[data-testid=labs-scrub-bar]") as HTMLElement;
		const pill = back.closest(".reader-browse-bar");
		expect(
			pill?.classList.contains("reader-browse-bar--over-label"),
			"over the shown bar's label, above the resting line as on the classic reader (LESE-247)",
		).toBe(!bar.classList.contains("reader-progress-bar--resting"));
		expect(pill?.parentElement, "positioned on the progress bar's box").toBe(bar.parentElement);
		expect(bar.contains(back), "outside the bar, so its taps do not scrub").toBe(false);
		const below = [...view.container.querySelectorAll("button")].filter(
			(b) =>
				bar.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING &&
				!bar.contains(b) &&
				!pill?.contains(b),
		);
		expect(below).toEqual([]);
	});

	it("Read from here after a link jump saves the jumped-to spot", async () => {
		view = await openReady();
		await click(anchor(view, "a.lf-link[data-target]"));
		for (let i = 0; i < 5; i++) await flush();
		await click(view.getButton("Read from here"));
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
		expect(document.querySelector("[data-testid=labs-footnote]")?.textContent).toContain(note);
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("closing the note puts the focus back on the reference that opened it (LESE-246 ac-4)", async () => {
		view = await openReady();
		const ref = anchor(view, "a.lf-footnote-ref[data-footnote-ref=n1]");
		await enter(ref);
		const popup = document.querySelector("[data-testid=labs-footnote]");
		expect(popup?.contains(document.activeElement)).toBe(true);
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		for (let i = 0; i < 5; i++) await flush();
		expect(document.querySelector("[data-testid=labs-footnote]")).toBeNull();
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
