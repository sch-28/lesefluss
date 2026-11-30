import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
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
	getBookImageData: vi.fn(async () => "data:image/png;base64,iVBORw0KGgo="),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
	getEntriesForBook: vi.fn(async () => []),
	getBookmarksByBook: vi.fn(async () => [] as unknown[]),
	getNextChapter: vi.fn(async () => ({ id: "chapter-2", chapterIndex: 1 })),
	getPreviousChapter: vi.fn(async () => null),
	getSeriesChapterCounts: vi.fn(async () => new Map([["series-1", 3]])),
	getSeries: vi.fn(async () => ({ id: "series-1", provider: "royalroad" })),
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
const navigate = vi.hoisted(() => vi.fn());
const openLink = vi.hoisted(() => vi.fn());
const input = vi.hoisted(() => ({
	books: [] as import("../input/attach-input").BookInput[],
}));
vi.mock("../input/attach-input", async (importOriginal) => {
	const real = await importOriginal<typeof import("../input/attach-input")>();
	return {
		...real,
		attachInput: (...args: Parameters<typeof real.attachInput>) => {
			const book = real.attachInput(...args);
			input.books.push(book);
			return book;
		},
	};
});

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: false }) }));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title, left }: { title: string; left?: React.ReactNode }) => (
		<header>
			{left}
			<h1>{title}</h1>
		</header>
	),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
	useNavigate: () => navigate,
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
vi.mock("@/pages/reader/dictionary-modal", () => ({
	default: ({ word, onClose }: { word: string | null; onClose: () => void }) =>
		word ? (
			<output data-testid="dictionary">
				{word}
				<button type="button" onClick={onClose}>
					Close dictionary
				</button>
			</output>
		) : null,
}));
vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));

const { default: ReaderShell } = await import("../shell/reader-shell");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");
const { allCommands } = await import("@/commands/registry");
const { useChapterNav } = await import("../shell/use-chapter-nav");

const words = (p: number, n: number) => Array.from({ length: n }, (_, w) => `p${p}w${w}`).join(" ");
const intro = `See ${words(0, 20)}`;
const caption = "A map of the coast";
const outro = words(2, 20);
const text = [intro, caption, outro].join("\n\n");
const captionStart = intro.length + 2;
const outroStart = captionStart + caption.length + 2;
const markup = serializeBookMarkup(
	markupOf({
		blocks: [
			block("paragraph", { start: 0, end: intro.length }),
			block(
				"figure",
				{ start: captionStart, end: captionStart + caption.length },
				{
					width: 640,
					height: 480,
					children: [block("caption", { start: captionStart, end: captionStart + caption.length })],
				},
			),
			block("paragraph", { start: outroStart, end: text.length }),
		],
		marks: [{ type: "link", href: "https://example.org/map", start: 0, end: 3 }],
		imageAnchors: [{ at: textOffset(captionStart), image: "map", alt: "Map" }],
	}),
);
const wordCount = WordIndex.build(text).wordCount;

let bookCounter = 0;
let bookId = "";
const startWord = 5;

function seed(extra: object = {}) {
	db.getBook.mockResolvedValue({
		id: bookId,
		title: "Coast",
		wordPosition: startWord,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
		chapterIndex: null,
		...extra,
	});
}

beforeEach(() => {
	bookId = `media-${++bookCounter}`;
	seed();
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
	const r = await render(<ReaderShell id={bookId} />);
	for (let i = 0; i < 25; i++) await flush();
	return r;
}

const controller = () =>
	peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.controller;
const saved = () => db.updateBook.mock.calls.length + db.writeReaderPosition.mock.calls.length;

describe("links and figures on the new reader", () => {
	it("looks a selected word up and closing the dictionary leaves the position as it was", async () => {
		view = await openReady();
		const outroWord = 21 + caption.split(" ").length;
		await act(async () => void input.books.at(-1)?.select({ start: outroWord, end: outroWord }));
		for (let i = 0; i < 5; i++) await flush();
		await click(view.getButton("Look up"));
		expect(view.container.querySelector("[data-testid=dictionary]")?.textContent).toContain("p2w0");
		await click(view.getButton("Close dictionary"));
		expect(view.container.querySelector("[data-testid=dictionary]")).toBeNull();
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("opens a web link outside the reader and leaves the position alone", async () => {
		view = await openReady();
		const link = view.container.querySelector<HTMLAnchorElement>("a.lf-link[href]");
		expect(link).not.toBeNull();
		await click(link as HTMLAnchorElement);
		expect(openLink).toHaveBeenCalledWith("https://example.org/map");
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});

	it("a tap that ends a selection on a link only ends it", async () => {
		view = await openReady();
		const link = view.container.querySelector<HTMLAnchorElement>("a.lf-link[href]");
		await act(async () => void input.books.at(-1)?.select({ start: 1, end: 2 }));
		await act(async () => {
			link?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		await click(link as HTMLAnchorElement);
		expect(openLink).not.toHaveBeenCalled();
		expect(input.books.at(-1)?.selection()).toBeNull();
	});

	it("shows a figure at its own size, not draggable, so a late decode moves no text", async () => {
		view = await openReady();
		const img = view.container.querySelector<HTMLImageElement>("img.lf-image");
		expect([img?.width, img?.height, img?.draggable]).toEqual([640, 480, false]);
	});

	it("opens a tapped figure full screen and comes back to the same word", async () => {
		view = await openReady();
		const img = view.container.querySelector<HTMLImageElement>("img.lf-image");
		expect(img?.src).toMatch(/^data:image/);
		await click(img as HTMLImageElement);
		const zoom = document.querySelector("[data-testid=reader-image-zoom]");
		expect(zoom?.querySelector("img")?.getAttribute("src")).toBe(img?.src);
		expect(zoom?.querySelector("img")?.getAttribute("draggable")).toBe("false");
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await flush();
		expect(document.querySelector("[data-testid=reader-image-zoom]")).toBeNull();
		expect(controller()?.word()).toBe(startWord);
		expect(saved()).toBe(0);
	});
});

describe("the image viewer's close (LESE-255)", () => {
	it("is a 44px dark-backed button outside the image's scroll, and closes the viewer", async () => {
		view = await openReady();
		await click(view.container.querySelector<HTMLImageElement>("img.lf-image") as HTMLImageElement);
		const zoom = document.querySelector("[data-testid=reader-image-zoom]");
		const closes = [...(zoom?.querySelectorAll("button") ?? [])].filter(
			(b) => b.textContent === "Close",
		);
		expect(closes).toHaveLength(1);
		const [close] = closes;
		expect(close.className).toMatch(/\bsize-11\b/);
		expect(close.className).toMatch(/\bbg-black\/70\b/);
		expect(close.className).toContain("var(--safe-top)");
		expect(close.parentElement).toBe(zoom);
		expect(zoom?.querySelector(".overflow-auto")?.contains(close)).toBe(false);
		await click(close);
		await flush();
		expect(document.querySelector("[data-testid=reader-image-zoom]")).toBeNull();
		expect(controller()?.word()).toBe(startWord);
	});
});

describe("the image viewer and the page's inverted line art (LESE-275)", () => {
	const zoomedImg = () =>
		document.querySelector<HTMLImageElement>("[data-testid=reader-image-zoom] img");
	const zoomButton = (name: string) =>
		[
			...document.querySelectorAll<HTMLButtonElement>("[data-testid=reader-image-zoom] button"),
		].find((b) => b.getAttribute("aria-label") === name);

	it("opens an image the page inverts as it looks there, and switches to the original per viewing", async () => {
		view = await openReady();
		const img = view.container.querySelector<HTMLImageElement>("img.lf-image") as HTMLImageElement;
		img.style.filter = "invert(1)";
		await click(img);
		expect(zoomedImg()?.style.filter).toBe("invert(1)");
		await click(zoomButton("Show original") as HTMLButtonElement);
		expect(zoomedImg()?.style.filter).toBe("");
		expect(zoomButton("Show as on the page")).toBeDefined();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await flush();
		await click(img);
		expect(zoomedImg()?.style.filter, "the next viewing starts as on the page").toBe("invert(1)");
		expect(img.style.filter, "the page is untouched").toBe("invert(1)");
	});

	it("shows an image the page does not invert as it is, with no switch", async () => {
		view = await openReady();
		await click(view.container.querySelector<HTMLImageElement>("img.lf-image") as HTMLImageElement);
		expect(zoomedImg()?.style.filter).toBe("");
		expect(zoomButton("Show original")).toBeUndefined();
	});
});

describe("a web serial's chapters on the new reader", () => {
	const chapter = { seriesId: "series-1", chapterIndex: 0, chapterStatus: "fetched" };

	it("opens the next chapter once reading settles on the last word", async () => {
		seed(chapter);
		view = await openReady();
		await act(async () => controller()?.navigate(wordCount - 1, "settle"));
		await flush();
		await flush();
		expect(db.getNextChapter).toHaveBeenCalledWith("series-1", 0);
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "chapter-2" },
			replace: true,
		});
	});

	it("L12: moving on keeps the left chapter at the word read there and opens the next chapter at its own word", async () => {
		const left = bookId;
		const next = `${bookId}-next`;
		const row = (id: string) => ({
			id,
			title: "Coast",
			wordPosition: id === left ? startWord : 7,
			updatedAt: 1,
			lastRead: 1,
			contentRev: 1,
			...chapter,
			chapterIndex: id === left ? 0 : 1,
		});
		db.getBook.mockImplementation(async (id: string) => row(id));
		db.getNextChapter.mockResolvedValueOnce({ id: next, chapterIndex: 1 });
		const writesFor = (id: string) =>
			(db.writeReaderPosition.mock.calls as unknown as [string, { wordPosition: number }][])
				.filter(([bookOf]) => bookOf === id)
				.map(([, written]) => written.wordPosition);

		view = await openReady();
		await act(async () => controller()?.navigate(wordCount - 1, "settle"));
		for (let i = 0; i < 5; i++) await flush();
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: next },
			replace: true,
		});
		view.unmount();
		bookId = next;
		view = await openReady();

		expect(controller()?.word()).toBe(7);
		expect(writesFor(next)).toEqual([]);
		expect(writesFor(left)).toEqual([wordCount - 1]);
	});

	it("does not move on from a word short of the end, nor on a tap on the last word", async () => {
		seed(chapter);
		view = await openReady();
		await act(async () => controller()?.navigate(wordCount - 2, "settle"));
		await act(async () => controller()?.tapWord(wordCount - 1));
		await flush();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("offers the next chapter once its last word is on screen, and opens it from there, reading the browsed spot", async () => {
		const readFromHere = vi.fn();
		const session = {
			controller: { subscribe: () => () => {}, browseAnchor: () => 40, readFromHere },
			renderer: { model: { wordChars: { length: 100 } } },
		};
		const layoutView = {
			api: { visibleWords: () => ({ first: 80, last: 99 }) },
			onMoved: () => () => {},
		};
		const book = { id: "chapter-1", ...chapter } as never;
		function Footer() {
			return useChapterNav(book, layoutView as never, session as never, true).footer;
		}
		view = await render(<Footer />);
		for (let i = 0; i < 5; i++) await flush();
		await click(view.getButton(/^Next/));
		expect(readFromHere).toHaveBeenCalled();
		await flush();
		await flush();
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "chapter-2" },
			replace: true,
		});
	});

	it("I11: two settles on the last word and RSVP running out move on to the next chapter exactly once", async () => {
		let onWord: (word: number, source: string) => void = () => {};
		const session = {
			controller: {
				subscribe: (fn: typeof onWord) => {
					onWord = fn;
					return () => {};
				},
				browseAnchor: () => null,
				readFromHere: vi.fn(),
			},
			renderer: { model: { wordChars: { length: 100 } } },
		};
		const layoutView = {
			api: { visibleWords: () => ({ first: 80, last: 99 }) },
			onMoved: () => () => {},
		};
		const book = { id: "chapter-1", ...chapter } as never;
		let nav!: ReturnType<typeof useChapterNav>;
		function Footer() {
			nav = useChapterNav(book, layoutView as never, session as never, true);
			return nav.footer;
		}
		let found!: (next: { id: string; chapterIndex: number }) => void;
		db.getNextChapter.mockReturnValueOnce(
			new Promise((resolve) => {
				found = resolve;
			}),
		);
		view = await render(<Footer />);
		for (let i = 0; i < 5; i++) await flush();

		await act(async () => {
			onWord(99, "settle");
			onWord(99, "settle");
			void nav.onRsvpFinished();
		});
		await act(async () => found({ id: "chapter-2", chapterIndex: 1 }));
		await act(async () => {
			onWord(99, "settle");
			void nav.onRsvpFinished();
		});
		for (let i = 0; i < 5; i++) await flush();

		expect(navigate).toHaveBeenCalledTimes(1);
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "chapter-2" },
			replace: true,
		});
	});

	it("holds the chapter row from the start, so reaching the end never resizes the text", async () => {
		let last = 50;
		let moved = () => {};
		const session = {
			controller: { subscribe: () => () => {}, browseAnchor: () => null, readFromHere: vi.fn() },
			renderer: { model: { wordChars: { length: 100 } } },
		};
		const layoutView = {
			api: { visibleWords: () => ({ first: 0, last }) },
			onMoved: (fn: () => void) => {
				moved = fn;
				return () => {};
			},
		};
		const book = { id: "chapter-1", ...chapter } as never;
		function Footer() {
			return useChapterNav(book, layoutView as never, session as never, true).footer;
		}
		view = await render(<Footer />);
		for (let i = 0; i < 5; i++) await flush();
		const row = view.container.querySelector<HTMLElement>("[data-testid=chapter-nav-row]");
		expect(row?.classList.contains("invisible")).toBe(true);
		expect(row?.hasAttribute("inert")).toBe(true);
		last = 99;
		await act(async () => moved());
		expect(row?.isConnected).toBe(true);
		expect(row?.classList.contains("invisible")).toBe(false);
		expect(row?.hasAttribute("inert")).toBe(false);
	});

	it("the header offers previous and next chapter after Back, as on the classic reader", async () => {
		seed(chapter);
		view = await openReady();
		expect(
			view.getButton("Previous chapter").disabled,
			"the first chapter has none before it",
		).toBe(true);
		for (const name of ["Previous chapter", "Next chapter"])
			expect(view.getButton(name).className, `${name}: 44px (LESE-255)`).toMatch(/\bsize-11\b/);
		await click(view.getButton("Next chapter"));
		await flush();
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "chapter-2" },
			replace: true,
		});
	});

	it("a book that is not a serial has no chapter buttons in its header", async () => {
		view = await openReady();
		expect(view.queryButton("Next chapter")).toBeNull();
	});

	it("never moves on for a book that is not a serial", async () => {
		view = await openReady();
		await act(async () => controller()?.navigate(wordCount - 1, "settle"));
		await flush();
		expect(db.getNextChapter).not.toHaveBeenCalled();
	});

	it("shows the locked chapter's notice instead of an empty reader", async () => {
		seed({ ...chapter, chapterStatus: "locked" });
		view = await openReady();
		expect(view.container.querySelector("[data-testid=reader-text]")).toBeNull();
		expect(view.container.textContent).toMatch(/paywall/i);
	});
});

describe("the screen while reading on the new reader", () => {
	it("stays awake in RSVP as on the classic reader and is let go on leaving it and the book", async () => {
		const release = vi.fn(async () => {});
		const request = vi.fn(async () => ({ release }));
		Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
		const toggle = () =>
			allCommands()
				.find((c) => c.id === "reader.rsvp-toggle")
				?.run();
		try {
			view = await openReady();
			expect(request).not.toHaveBeenCalled();
			await act(async () => toggle());
			for (let i = 0; i < 5; i++) await flush();
			expect(request).toHaveBeenCalledWith("screen");
			await act(async () => toggle());
			await flush();
			expect(release).toHaveBeenCalledTimes(1);
			await act(async () => toggle());
			for (let i = 0; i < 5; i++) await flush();
			expect(request).toHaveBeenCalledTimes(2);
			view.unmount();
			view = undefined;
			expect(release).toHaveBeenCalledTimes(2);
		} finally {
			Reflect.deleteProperty(navigator, "wakeLock");
		}
	});
});
