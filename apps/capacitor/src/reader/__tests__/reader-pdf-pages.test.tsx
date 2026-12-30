import { WordIndex } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import { activeCommands } from "@/commands/registry";
import { SETTLE_MS } from "@/pages/reader/drag-turn";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { click, flush, type Rendered, render } from "../../test/render";
import { RELEASE_GRACE_MS } from "../grace-registry";
import { DOUBLE_TAP_MS } from "../pages/click-pairs";
import type { PageRenderer, PageSize } from "../pages/page-renderer";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	markBookFinished: vi.fn(async () => true),
	markBookNotFinished: vi.fn(async () => {}),
	setPageOptions: vi.fn(async () => {}),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	getBookChapters: vi.fn(async () => [] as { title: string; startWord: number }[]),
	loadBookWordIndex: vi.fn(async () => null),
	getSettings: vi.fn(async () => ({ paginationStyle: "page" })),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
	getEntriesForBook: vi.fn(async () => []),
	getBookmarksByBook: vi.fn(async () => []),
	addBookmark: vi.fn(async () => {}),
	getMembershipDetails: vi.fn(async () => new Map()),
	getCollectionMembers: vi.fn(async () => [] as unknown[]),
	getCollectionEntries: vi.fn(async () => []),
	getBooks: vi.fn(async () => [] as unknown[]),
	getBookCovers: vi.fn(async () => new Map()),
}));
const pdf = vi.hoisted(() => ({ open: vi.fn(), drawn: [] as number[] }));
/** Each page starts 2000 words on from the last, unless a test unlinks some. */
const maps = vi.hoisted(() => ({
	unlinked: new Set<number>(),
	isOnDevice: true,
	isStored: true,
	built: null as Promise<unknown> | null,
}));
const telemetry = vi.hoisted(() => ({ failed: vi.fn() }));
const copied = vi.hoisted(() => vi.fn(async (_text: string) => {}));
const router = vi.hoisted(() => ({ navigate: vi.fn() }));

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
vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));
// A portal like the real drawer: its presses bubble through React to the page.
vi.mock("@/pages/reader/dictionary-modal", async () => {
	const { createPortal } = await import("react-dom");
	return {
		default: ({ word }: { word: string | null }) =>
			word ? createPortal(<output data-testid="dictionary">{word}</output>, document.body) : null,
	};
});
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: false, isSyncing: false }),
}));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light", isEinkMode: false, customThemes: [], systemThemes: [] }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title, right }: { title: string; right?: React.ReactNode }) => (
		<header>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/services/db/queries/page-books", async (importOriginal) => ({
	...(await importOriginal<object>()),
	setPageOptions: db.setPageOptions,
}));
vi.mock("@/services/db/queries/page-marks", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getPageMarksByBook: async () => [],
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => router,
	useNavigate: () => router.navigate,
}));
vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: vi.fn(async () => {}),
		onDevicePositionUpdate: () => () => {},
	}),
}));
vi.mock("@/services/telemetry/reader-events", async (importOriginal) => ({
	...(await importOriginal<object>()),
	reportPageViewFailed: telemetry.failed,
}));
vi.mock("@/services/page-maps", async (importOriginal) => ({
	...(await importOriginal<object>()),
	buildPageMapFor: () => maps.built,
	currentPageMap: async () => (maps.isStored ? pageMap() : null),
}));
function pageMap() {
	const starts = Array.from({ length: 40 }, (_, page) =>
		maps.unlinked.has(page) ? null : page * WORDS_PER_PAGE,
	);
	return { starts, status: starts.map((start) => (start === null ? "unlinked" : "lead")) };
}
vi.mock("@/services/originals", async (importOriginal) => ({
	...(await importOriginal<object>()),
	openOriginal: async () => {
		if (!maps.isOnDevice) throw new Error("FILE_READ_FAILED");
		return { size: 1000, read: async () => new Uint8Array() };
	},
}));
vi.mock("../pages/pdf-pages", async (importOriginal) => ({
	...(await importOriginal<object>()),
	openPdfPages: pdf.open,
}));
vi.mock("@/pages/reader/copy-selection", () => ({ copySelection: copied }));
vi.mock("../pages/pdf-page-leads", () => ({ readPdfPageLeads: async () => ["lead"] }));

const { default: ReaderShell } = await import("../shell/reader-shell");
const { PagesOpenFailure } = await import("../pages/page-errors");
const { setPageLayout } = await import("@/services/page-layout");

const WORDS_PER_PAGE = 2000;
const LETTER = { width: 612, height: 792 };

/** Sizes are known only once measured, as with a real file. */
function fakePdf(
	pageCount: number,
	sizeOf: (index: number) => PageSize = () => LETTER,
): PageRenderer {
	const measured = new Map<number, PageSize>();
	return {
		pageCount,
		size: (index) => measured.get(index) ?? null,
		measure: async (index) => {
			measured.set(index, sizeOf(index));
			return sizeOf(index);
		},
		draw: async (index, scale) => {
			pdf.drawn.push(index);
			return { element: document.createElement("canvas"), scale, release() {} };
		},
		close: async () => {},
	};
}

const resizeCallbacks: (() => void)[] = [];
const viewport = { width: 400, height: 600 };
beforeAll(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: (entries: ResizeObserverEntry[]) => void) {
				resizeCallbacks.push(() => callback([]));
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get: () => viewport.width,
	});
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get: () => viewport.height,
	});
});
afterAll(async () => {
	// The last closed session is disposed after its grace; it must run before the DOM is torn down.
	await new Promise((resolve) => setTimeout(resolve, RELEASE_GRACE_MS + 50));
	vi.unstubAllGlobals();
	delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
	delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
	db.getBookChapters.mockResolvedValue([]);
	db.getHighlightsByBook.mockResolvedValue([]);
	pdf.drawn.length = 0;
	resizeCallbacks.length = 0;
	maps.unlinked.clear();
	maps.isOnDevice = true;
	maps.isStored = true;
	maps.built = null;
	db.getMembershipDetails.mockResolvedValue(new Map());
	db.getCollectionMembers.mockResolvedValue([]);
	db.getBooks.mockResolvedValue([]);
	localStorage.clear();
	viewport.width = 400;
	viewport.height = 600;
});

async function openPdf(
	id: string,
	{
		wordCount = 100_000,
		wordPosition = 1234,
		view = "pages",
		pageOptions = null as string | null,
		isRsvpStart = false,
		at = undefined as number | undefined,
	} = {},
): Promise<Rendered> {
	if (!localStorage.getItem(`lesefluss:reader-view:${id}`))
		localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view }));
	db.getBook.mockResolvedValue({
		id,
		title: "A Printed Report",
		fileFormat: "pdf",
		filePath: `books/${id}.pdf`,
		wordCount,
		wordPosition,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
		pageOptions,
		pageOptionsUpdatedAt: pageOptions ? 1 : 0,
	});
	const r = await render(<ReaderShell id={id} isRsvpStart={isRsvpStart} at={at} />);
	for (let i = 0; i < 20; i++) await flush();
	return r;
}

const page = (r: Rendered) =>
	r.container.querySelector<HTMLElement>("[data-testid=page-view-page]");
const pageArea = (r: Rendered) =>
	r.container.querySelector<HTMLElement>("[data-testid=reader-pages]");
const tapAt = async (area: HTMLElement, x: number) => {
	area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 600 }) as DOMRect;
	await act(async () => {
		for (const type of ["pointerdown", "pointerup"])
			area.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					isPrimary: true,
					button: 0,
					pointerId: 1,
					clientX: x,
					clientY: 100,
				}),
			);
		// A middle tap acts once no second tap came: it might have been a double tap's first.
		await new Promise((resolve) => setTimeout(resolve, DOUBLE_TAP_MS + 20));
	});
};
const pressKey = (key: string) =>
	act(async () => {
		document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
		document.body.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
	});
const savedWords = () =>
	(db.writeReaderPosition.mock.calls as unknown as [string, { wordPosition: number }][]).map(
		([, row]) => row.wordPosition,
	);
const nothingSaved = () => {
	expect(db.writeReaderPosition).not.toHaveBeenCalled();
	expect(db.updateBook).not.toHaveBeenCalled();
	expect(db.markBookFinished).not.toHaveBeenCalled();
};

describe("a PDF's pages in the reader", () => {
	it("opens on the first page, named for screen readers, with the reader's header and no word controls", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-open");
		expect(pdf.open).toHaveBeenCalledWith(expect.objectContaining({ key: "books/pdf-open.pdf" }));
		expect(page(view)?.getAttribute("aria-label")).toBe("Page 1 of 3");
		expect(page(view)?.dataset.status).toBe("drawn");
		expect(view.container.querySelector("h1")?.textContent).toBe("A Printed Report");
		expect(view.queryButton("Appearance")).not.toBeNull();
		expect(view.queryButton(/Listen|RSVP/)).toBeNull();
		expect(view.queryButton("Bookmark")?.title).toBe("Bookmark here (B)");
		expect(db.getBookContent).not.toHaveBeenCalled();
		nothingSaved();
	});

	it("turns with the buttons, keys and tap thirds, saving each page's first word", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-turn");
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		await click(view.getButton("Next page"));
		expect(area.dataset.page).toBe("2");
		await pressKey("ArrowRight");
		expect(area.dataset.page).toBe("3");
		await pressKey("End");
		expect(area.dataset.page).toBe("5");
		await tapAt(area, 20);
		expect(area.dataset.page).toBe("4");
		await click(view.getButton("Previous page"));
		expect(area.dataset.page).toBe("3");
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(2 * WORDS_PER_PAGE);
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("LESE-295: a dragged page follows the finger; let go short it slides back and saves nothing, past a third it turns and saves once", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-drag");
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 600 }) as DOMRect;
		const pointer = (type: string, x: number) =>
			act(async () => {
				area.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						isPrimary: true,
						button: 0,
						pointerId: 3,
						clientX: x,
						clientY: 100,
					}),
				);
			});
		const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
		const shownPages = () =>
			view?.container.querySelectorAll(
				"[data-testid=page-view-page], [data-testid=page-view-turning]",
			).length ?? 0;

		await pointer("pointerdown", 250);
		await pointer("pointermove", 230);
		await pointer("pointermove", 200);
		expect(shownPages(), "the next page lies beside the one held").toBe(2);
		await pause(100);
		await pointer("pointermove", 200);
		await pointer("pointerup", 200);
		await pause(SETTLE_MS + 50);
		for (let i = 0; i < 10; i++) await flush();
		expect(area.dataset.page).toBe("1");
		expect(shownPages()).toBe(1);
		nothingSaved();

		await pointer("pointerdown", 280);
		await pointer("pointermove", 250);
		await pointer("pointermove", 100);
		await pause(100);
		await pointer("pointermove", 100);
		await pointer("pointerup", 100);
		expect(area.dataset.page, "the turn lands once the page has slid off").toBe("1");
		await pause(SETTLE_MS + 50);
		for (let i = 0; i < 20; i++) await flush();
		expect(area.dataset.page).toBe("2");
		expect(shownPages()).toBe(1);
		expect(savedWords()).toEqual([WORDS_PER_PAGE]);
	});

	it("a text PDF stays a word book: turning to its last page saves and finishes it (LESE-339 is page books only)", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-tap-through");
		await click(view.getButton("Next page"));
		await click(view.getButton("Next page"));
		expect(pageArea(view)?.dataset.page).toBe("3");
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(2 * WORDS_PER_PAGE);
		expect(db.markBookFinished).toHaveBeenCalled();
	});

	it("writes nothing on a resize, and comes back to its page", async () => {
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-resize", { wordPosition: 2500 });
		const drawsBefore = pdf.drawn.length;
		viewport.width = 800;
		viewport.height = 500;
		await act(async () => {
			for (const callback of resizeCallbacks) callback();
		});
		await flush();
		expect(pdf.drawn.length).toBeGreaterThan(drawsBefore);
		expect(pageArea(view)?.dataset.page).toBe("2");
		nothingSaved();
		view.unmount();
		view = await openPdf("pdf-resize", { wordPosition: 2500 });
		expect(pageArea(view)?.dataset.page).toBe("2");
		nothingSaved();
	});

	it("a book it can't open says so, offers the text, and reports only the reason", async () => {
		pdf.open.mockRejectedValue(new PagesOpenFailure("encrypted"));
		view = await openPdf("pdf-locked");
		expect(view.text()).toContain("These pages can't be shown.");
		expect(view.text()).toContain("protected with a password");
		expect(view.queryButton("Read as text")).not.toBeNull();
		expect(telemetry.failed).toHaveBeenCalledWith("encrypted");
		nothingSaved();
		await click(view.getButton("Read as text"));
		expect(JSON.parse(localStorage.getItem("lesefluss:reader-view:pdf-locked") ?? "")).toEqual({
			view: "text",
		});
	});

	it("a scan without text offers no text to read", async () => {
		pdf.open.mockRejectedValue(new PagesOpenFailure("damaged"));
		view = await openPdf("pdf-scan", { wordCount: 0 });
		expect(view.queryButton("Read as text")).toBeNull();
	});

	it("a page that fails to draw says so in place and draws again on Try again", async () => {
		const renderer = fakePdf(2);
		let fail = true;
		const draw = renderer.draw;
		renderer.draw = async (...args) => {
			if (fail) throw new Error("broken");
			return draw(...args);
		};
		pdf.open.mockResolvedValue(renderer);
		view = await openPdf("pdf-broken-page");
		expect(view.text()).toContain("This page can't be shown.");
		expect(view.queryButton("Read as text")).not.toBeNull();
		expect(telemetry.failed).toHaveBeenCalledWith("page");
		fail = false;
		await click(view.getButton("Try again"));
		expect(page(view)?.dataset.status).toBe("drawn");
	});

	it("a page whose file ranges can't be read says the file can't be shown here, with the text", async () => {
		const renderer = fakePdf(2);
		renderer.draw = async () => {
			throw new Error("FILE_READ_FAILED");
		};
		pdf.open.mockResolvedValue(renderer);
		view = await openPdf("pdf-unreadable-range");
		expect(view.text()).toContain("This file can't be shown on this device.");
		expect(view.queryButton("Read as text")).not.toBeNull();
		expect(telemetry.failed).toHaveBeenCalledWith("device");
		nothingSaved();
	});

	it("a file whose ranges can't be read at open says so, with the text", async () => {
		pdf.open.mockRejectedValue(new PagesOpenFailure("device"));
		view = await openPdf("pdf-unreadable-open");
		expect(view.text()).toContain("This file can't be shown on this device.");
		expect(view.queryButton("Read as text")).not.toBeNull();
		expect(telemetry.failed).toHaveBeenCalledWith("device");
	});

	it("sizes the first page's frame from its measured size, never a guess", async () => {
		pdf.open.mockResolvedValue(fakePdf(2, () => ({ width: 300, height: 300 })));
		view = await openPdf("pdf-square");
		expect(page(view)?.style.width).toBe("400px");
		expect(page(view)?.style.height).toBe("400px");
	});

	it("a page too tiny to fit fails inside the whole page box, never a collapsed frame", async () => {
		pdf.open.mockResolvedValue(fakePdf(2, () => ({ width: 1e-308, height: 1e-308 })));
		view = await openPdf("pdf-tiny");
		expect(view.text()).toContain("This page can't be shown.");
		expect(page(view)?.style.width).toBe("400px");
	});

	it("LESE-268.2: a tap, the Next page button or a key on the last page opens Next in the collection, saving nothing", async () => {
		const ordered = { collectionId: "trilogy", name: "Trilogy", ordered: true, isSeries: false };
		db.getMembershipDetails.mockResolvedValue(
			new Map([["pdf-next", [{ ...ordered, isCard: false, number: null }]]]),
		);
		const member = (bookId: string, seriesIndex: number) => ({
			collectionId: "trilogy",
			bookId,
			seriesIndex,
			position: null,
			deleted: false,
			updatedAt: 1,
		});
		db.getCollectionMembers.mockResolvedValue([member("pdf-next", 1), member("sequel", 2)]);
		db.getBooks.mockResolvedValue([
			{ id: "pdf-next", title: "A Printed Report", seriesIndex: null },
			{ id: "sequel", title: "The Second Report", seriesIndex: null },
		]);
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-next", { wordPosition: 2 * WORDS_PER_PAGE + 5 });
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		const offer = () => view?.container.querySelector("[data-testid=book-end-page]");
		const back = async () => {
			await click(view?.getButton("Back to the last page") as HTMLButtonElement);
			expect(offer()).toBeNull();
			expect(area.dataset.page).toBe("3");
		};
		expect(area.dataset.page).toBe("3");
		expect(offer()).toBeNull();
		await click(view.getButton("Next page"));
		expect(offer()?.textContent).toContain("Next in Trilogy");
		expect(offer()?.textContent).toContain("The Second Report");
		await back();
		await tapAt(area, 280);
		expect(offer()).not.toBeNull();
		await back();
		await pressKey("ArrowRight");
		expect(offer()).not.toBeNull();
		await back();
		const gestureBack = async (gesture: (page: Element) => void) => {
			await tapAt(area, 280);
			const page = offer();
			if (!page) throw new Error("no offer page");
			await act(async () => gesture(page));
			expect(offer()).toBeNull();
			expect(area.dataset.page).toBe("3");
		};
		const beside = (page: Element) =>
			page.querySelector<HTMLElement>(":scope > div > [aria-hidden]");
		await gestureBack((page) => beside(page)?.click());
		const pointer = (type: string, clientX: number) =>
			new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, pointerId: 1, clientX });
		await gestureBack((page) => {
			page.dispatchEvent(pointer("pointerdown", 40));
			page.dispatchEvent(pointer("pointerup", 200));
			beside(page)?.click();
		});
		for (let i = 0; i < 20; i++) await flush();
		nothingSaved();
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it("LESE-327: without an ordered collection the page after the last offers Mark as finished, opening there finishes nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-last", { wordPosition: 2 * WORDS_PER_PAGE + 5 });
		expect(pageArea(view)?.dataset.page).toBe("3");
		await pressKey("ArrowRight");
		const end = view.container.querySelector("[data-testid=book-end-page]");
		expect(end?.textContent).toContain("You reached the end");
		expect(end?.querySelector("[data-testid=collection-next]")).toBeNull();
		expect(view.queryButton("Mark as finished")).not.toBeNull();
		for (let i = 0; i < 5; i++) await flush();
		nothingSaved();
	});

	it("a middle tap shows and hides the bars, and turns announce the page", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-bars");
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		const live = () => view?.container.querySelector("[aria-live]")?.textContent ?? "";
		const resting = () => view?.container.querySelector(".reader-progress-bar--resting") !== null;
		expect(live()).not.toContain("Page");
		expect(resting()).toBe(true);
		await tapAt(area, 150);
		expect(resting()).toBe(false);
		await tapAt(area, 150);
		expect(resting()).toBe(true);
		expect(area.dataset.page).toBe("1");
		await click(view.getButton("Next page"));
		await flush();
		expect(live()).toContain("Page 2 of 5");
	});

	it("a quick run of turns keeps following the reader, never stalling as a skim", async () => {
		pdf.open.mockResolvedValue(fakePdf(40));
		view = await openPdf("pdf-fast");
		for (let i = 0; i < 30; i++) await pressKey("ArrowRight");
		expect(pageArea(view)?.dataset.page).toBe("31");
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(30 * WORDS_PER_PAGE);
	});

	it("LESE-280: B and the ribbon mark a linked page's first word, saving no place; an unlinked page has none", async () => {
		maps.unlinked.add(1);
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-bookmark");
		const pressB = () =>
			act(async () => {
				dispatchCommandKey(new KeyboardEvent("keydown", { key: "b", cancelable: true }));
			});
		await pressB();
		expect(db.addBookmark).toHaveBeenLastCalledWith({ bookId: "pdf-bookmark", word: 0 });
		await click(view.getButton("Next page"));
		for (let i = 0; i < 20; i++) await flush();
		expect(view.getButton("Bookmark").disabled, "kept in place, so the header holds still").toBe(
			true,
		);
		await pressB();
		expect(db.addBookmark).toHaveBeenCalledOnce();
		await click(view.getButton("Next page"));
		for (let i = 0; i < 20; i++) await flush();
		const saves = db.writeReaderPosition.mock.calls.length;
		await click(view.getButton("Bookmark"));
		for (let i = 0; i < 20; i++) await flush();
		expect(db.writeReaderPosition).toHaveBeenCalledTimes(saves);
		expect(db.addBookmark).toHaveBeenLastCalledWith({
			bookId: "pdf-bookmark",
			word: 2 * WORDS_PER_PAGE,
		});
	});

	it("C9e: an unlinked page says the place stays, saves nothing, and turning back onto linked pages saves again", async () => {
		maps.unlinked.add(1);
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-unlinked");
		const note = () => view?.container.querySelector("[data-testid=unlinked-note]");
		expect(note()).toBeNull();
		await click(view.getButton("Next page"));
		for (let i = 0; i < 20; i++) await flush();
		expect(note()?.textContent).toContain("Reading here won't move your place in the book.");
		expect(note()?.getAttribute("role")).toBe("status");
		nothingSaved();
		await click(view.getButton("Dismiss"));
		expect(note()).toBeNull();
		view.unmount();
		view = await openPdf("pdf-unlinked");
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(note()).toBeNull();
		nothingSaved();
		await click(view.getButton("Next page"));
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords()).toEqual([2 * WORDS_PER_PAGE]);
	});

	it("C9: while the pages are being linked they show and save nothing; the map then places them without a write", async () => {
		maps.isStored = false;
		let link = (_: unknown) => {};
		maps.built = new Promise((resolve) => {
			link = resolve;
		});
		pdf.open.mockResolvedValue(fakePdf(6));
		view = await openPdf("pdf-linking", { wordPosition: 6500 });
		expect(page(view)?.dataset.status).toBe("drawn");
		expect(pageArea(view)?.dataset.page).toBe("1");
		await click(view.getButton("Next page"));
		for (let i = 0; i < 10; i++) await flush();
		nothingSaved();
		expect(view.container.querySelector("[data-testid=unlinked-note]")).toBeNull();
		await act(async () => link(pageMap()));
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("2");
		nothingSaved();
		await click(view.getButton("Next page"));
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords()).toEqual([2 * WORDS_PER_PAGE]);
	});

	it("C9b: switching Pages, Text and back several times writes nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-switch", { wordPosition: 2500 });
		const { setReaderView } = await import("@/services/reader-view");
		for (const next of ["text", "pages", "text", "pages"] as const) {
			await act(async () => setReaderView("pdf-switch", next));
			for (let i = 0; i < 10; i++) await flush();
		}
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(
			db.loadBookWordIndex,
			"Text and Pages share one copy of the book's words",
		).toHaveBeenCalledTimes(1);
		nothingSaved();
	});

	it("marks the saved word's line when the page opens for it", async () => {
		const renderer = fakePdf(3);
		renderer.textLines = async () => [
			{ top: 0.1, bottom: 0.15, text: "one two three" },
			{ top: 0.2, bottom: 0.25, text: "four five six" },
		];
		pdf.open.mockResolvedValue(renderer);
		view = await openPdf("pdf-mark", { wordPosition: WORDS_PER_PAGE + 4 });
		const mark = view.container.querySelector<HTMLElement>("[data-testid=page-here-mark]");
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(mark?.style.top).toBe("20%");
		expect(mark?.dataset.shown).toBe("true");
		expect(mark?.getAttribute("aria-hidden")).toBe("true");
		await click(view.getButton("Next page"));
		expect(view.container.querySelector("[data-testid=page-here-mark]")).toBeNull();
	});

	describe("a text page's words", () => {
		/** Each character a hundredth of the page wide, the lines a tenth apart. */
		const hyphenated = (renderer: PageRenderer) => {
			renderer.textLines = async () =>
				["a long sen-", "tence ends"].map((text, i) => ({
					top: 0.1 * (i + 1),
					bottom: 0.1 * (i + 1) + 0.05,
					text,
					runs: [
						{ text, rect: { x: 0.1, y: 0.1 * (i + 1), width: text.length / 100, height: 0.05 } },
					],
				}));
			return renderer;
		};
		/** The page fills the 400×600 view, so a word at page fractions (x, y) is at (400x, 600y). */
		const atPage = (x: number, y: number) => ({ clientX: 400 * x, clientY: 600 * y });
		const press = (
			area: HTMLElement,
			type: string,
			at: { clientX: number; clientY: number },
			pointerType: string,
		) =>
			act(async () => {
				area.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						isPrimary: true,
						button: 0,
						pointerId: 1,
						pointerType,
						...at,
					}),
				);
			});
		const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
		let boxes: { mockRestore(): void } | undefined;
		beforeEach(() => {
			boxes = vi
				.spyOn(HTMLElement.prototype, "getBoundingClientRect")
				.mockReturnValue(new DOMRect(0, 0, 400, 600));
		});
		afterEach(() => boxes?.mockRestore());

		it("a long press on a word selects it with its hyphenated end, turns nothing and copies it joined", async () => {
			pdf.open.mockResolvedValue(hyphenated(fakePdf(3)));
			view = await openPdf("pdf-select", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const area = pageArea(view) as HTMLElement;
			expect(view.container.querySelector("[data-testid=page-text-layer]")).not.toBeNull();
			await press(area, "pointerdown", atPage(0.2, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.2, 0.12), "touch");
			expect(view.container.querySelectorAll("[data-testid=page-text-selected]")).toHaveLength(2);
			expect(view.queryButton("Look up")).not.toBeNull();
			// No book words loaded: the words link to nothing a highlight could keep.
			for (const name of ["Highlight", "Note"]) {
				expect(view.getButton(name).getAttribute("aria-disabled")).toBe("true");
				expect(view.getButton(name).title).toBe(
					"This part of the page isn't linked to the book's text",
				);
			}
			expect(area.dataset.page).toBe("2");
			await click(view.getButton("Copy"));
			expect(copied).toHaveBeenCalledWith("sentence");
			expect(view.container.querySelector("[data-testid=page-text-selected]")).toBeNull();
			nothingSaved();
		});

		it("a mouse drag from a word selects along the lines instead of panning; a tap then closes it, turning nothing", async () => {
			pdf.open.mockResolvedValue(hyphenated(fakePdf(3)));
			view = await openPdf("pdf-drag", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const area = pageArea(view) as HTMLElement;
			await press(area, "pointerdown", atPage(0.14, 0.12), "mouse");
			await press(area, "pointermove", atPage(0.15, 0.22), "mouse");
			await press(area, "pointerup", atPage(0.15, 0.22), "mouse");
			await click(view.getButton("Copy"));
			expect(copied).toHaveBeenCalledWith("long sentence");
			await press(area, "pointerdown", atPage(0.14, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.14, 0.12), "touch");
			expect(view.queryButton("Copy")).not.toBeNull();
			const { consumeBackPress } = await import("@lesefluss/ui/overlay-back");
			await act(async () =>
				expect(consumeBackPress(), "back closes the selection first").toBe(true),
			);
			expect(view.queryButton("Copy")).toBeNull();
			expect(consumeBackPress(), "the next back leaves the book").toBe(false);
			await press(area, "pointerdown", atPage(0.14, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.14, 0.12), "touch");
			await press(area, "pointerdown", atPage(0.9, 0.5), "touch");
			await press(area, "pointerup", atPage(0.9, 0.5), "touch");
			await wait(DOUBLE_TAP_MS + 20);
			expect(view.queryButton("Copy")).toBeNull();
			expect(area.dataset.page).toBe("2");
			nothingSaved();
		});

		it("the end handle dragged along the line and onto the next selects to the word above the finger; Copy copies it", async () => {
			pdf.open.mockResolvedValue(hyphenated(fakePdf(3)));
			view = await openPdf("pdf-handle", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const area = pageArea(view) as HTMLElement;
			await press(area, "pointerdown", atPage(0.14, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.14, 0.12), "touch");
			const handle = view.container.querySelector(
				"[data-testid=selection-handle-end]",
			) as HTMLElement;
			expect(handle).not.toBeNull();
			// The finger is on the circle below its word: the word it picks is 24 px above the finger.
			const below = (x: number, y: number) => ({ clientX: 400 * x, clientY: 600 * y + 24 });
			await press(handle, "pointerdown", below(0.14, 0.12), "touch");
			await press(handle, "pointermove", below(0.19, 0.12), "touch");
			expect(view.container.querySelectorAll("[data-testid=page-text-selected]")).toHaveLength(3);
			await press(handle, "pointermove", below(0.18, 0.22), "touch");
			await press(handle, "pointerup", below(0.18, 0.22), "touch");
			expect(area.dataset.page).toBe("2");
			await click(view.getButton("Copy"));
			expect(copied).toHaveBeenCalledWith("long sentence ends");
			nothingSaved();
		});

		it("Look up takes a selection of several words whole, as a phrase (LESE-292)", async () => {
			pdf.open.mockResolvedValue(hyphenated(fakePdf(3)));
			view = await openPdf("pdf-phrase", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const area = pageArea(view) as HTMLElement;
			await press(area, "pointerdown", atPage(0.14, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.14, 0.12), "touch");
			const handle = view.container.querySelector(
				"[data-testid=selection-handle-end]",
			) as HTMLElement;
			const below = (x: number, y: number) => ({ clientX: 400 * x, clientY: 600 * y + 24 });
			await press(handle, "pointerdown", below(0.14, 0.12), "touch");
			await press(handle, "pointermove", below(0.19, 0.12), "touch");
			await press(handle, "pointerup", below(0.19, 0.12), "touch");
			await click(view.getButton("Look up"));
			expect(document.querySelector("[data-testid=dictionary]")?.textContent).toBe("long sentence");
		});

		it("in the scroll strip, pressing the bar's Copy copies; it is no tap that closes the selection first", async () => {
			setPageLayout("pdf-strip-select", "scroll");
			pdf.open.mockResolvedValue(hyphenated(fakePdf(3)));
			view = await openPdf("pdf-strip-select", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const strip = view.container.querySelector("[data-testid=reader-strip]") as HTMLElement;
			expect(strip.querySelector("[data-testid=page-text-layer]")).not.toBeNull();
			await press(strip, "pointerdown", atPage(0.14, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(strip, "pointerup", atPage(0.14, 0.12), "touch");
			const copy = view.getButton("Copy");
			await press(copy, "pointerdown", atPage(0.5, 0.5), "touch");
			await press(copy, "pointerup", atPage(0.5, 0.5), "touch");
			await click(view.getButton("Copy"));
			expect(copied).toHaveBeenCalledWith("long");
		});

		it("a press inside the Look up drawer keeps it and the selection open", async () => {
			pdf.open.mockResolvedValue(hyphenated(fakePdf(3)));
			view = await openPdf("pdf-lookup", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const area = pageArea(view) as HTMLElement;
			await press(area, "pointerdown", atPage(0.14, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.14, 0.12), "touch");
			await click(view.getButton("Look up"));
			const drawer = document.querySelector("[data-testid=dictionary]") as HTMLElement;
			expect(drawer).not.toBeNull();
			await press(drawer, "pointerdown", atPage(0.5, 0.9), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(drawer, "pointerup", atPage(0.5, 0.9), "touch");
			expect(document.querySelector("[data-testid=dictionary]")).not.toBeNull();
			expect(view.container.querySelectorAll("[data-testid=page-text-selected]")).toHaveLength(1);
		});

		it("a page without text has no layer, and a long press there selects nothing", async () => {
			const renderer = fakePdf(3);
			renderer.textLines = async () => [];
			pdf.open.mockResolvedValue(renderer);
			view = await openPdf("pdf-scan", { wordPosition: WORDS_PER_PAGE });
			await wait(100);
			const area = pageArea(view) as HTMLElement;
			expect(view.container.querySelector("[data-testid=page-text-layer]")).toBeNull();
			await press(area, "pointerdown", atPage(0.2, 0.12), "touch");
			await wait(LONG_PRESS_MS + 50);
			await press(area, "pointerup", atPage(0.2, 0.12), "touch");
			expect(view.queryButton("Copy")).toBeNull();
			expect(area.dataset.page).toBe("2");
		});
	});

	it("opens as text when the file is not on this device, keeping the choice", async () => {
		maps.isOnDevice = false;
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-missing");
		expect(pageArea(view)).toBeNull();
		expect(pdf.open).not.toHaveBeenCalled();
		expect(localStorage.getItem("lesefluss:reader-view:pdf-missing")).toContain("pages");
		nothingSaved();
	});

	it("a request to start RSVP opens the text, which RSVP needs, and keeps it", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-rsvp", { isRsvpStart: true });
		expect(pageArea(view)).toBeNull();
		expect(localStorage.getItem("lesefluss:reader-view:pdf-rsvp")).toContain('"text"');
	});

	it("LESE-9.1: opening at a word (a search result) opens the text and keeps it, saving nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-at", { at: 5 });
		expect(pageArea(view)).toBeNull();
		expect(localStorage.getItem("lesefluss:reader-view:pdf-at")).toContain('"text"');
		nothingSaved();
	});
});

async function typeInto(field: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
const keyDown = (target: EventTarget, key: string, init: KeyboardEventInit = {}) =>
	act(async () => {
		target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
	});
const goToField = (r: Rendered) =>
	r.container.querySelector<HTMLInputElement>("input[aria-label='Go to page']");
const pageSlider = (r: Rendered) =>
	r.container.querySelector<HTMLElement>("[role=slider][aria-label='Page']");
const buttonWith = (text: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const isBrowsing = (r: Rendered) => r.container.querySelector("[data-testid=browse-bar]") !== null;

describe("going to a page, the page slider and zoom", () => {
	it("C9h: a typed page shows with the way back and saves nothing; Read here saves it", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-goto");
		await click(view.getButton("Page 1 of 5, go to page"));
		const field = goToField(view);
		if (!field) throw new Error("no go-to field");
		expect(field.placeholder).toBe("1-5");
		expect(field.inputMode).toBe("numeric");
		await typeInto(field, "4");
		await keyDown(field, "Enter");
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("4");
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
		await click(view.getButton("Read here, save this place"));
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(3 * WORDS_PER_PAGE);
	});

	it("browsing in Page view names itself in the header and holds the bar open with its row, covering no page; Back returns both (LESE-338)", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		db.getBookChapters.mockResolvedValue([{ title: "Findings", startWord: 3 * WORDS_PER_PAGE }]);
		view = await openPdf("pdf-browse-chrome", { wordPosition: WORDS_PER_PAGE });
		const bar = () => view?.container.querySelector("[data-testid=reader-page-bar]");
		const heading = () => view?.container.querySelector("h1")?.textContent;
		const isResting = () => bar()?.classList.contains("reader-progress-bar--resting");
		expect(isResting()).toBe(true);
		expect(heading()).toBe("A Printed Report");
		await click(view.getButton("Contents and annotations"));
		await click(buttonWith("Findings") as HTMLElement);
		for (let i = 0; i < 10; i++) await flush();
		const row = view.container.querySelector("[data-testid=browse-bar]");
		expect(row).not.toBeNull();
		expect(pageArea(view)?.contains(row as Node), "the row covers no page").toBe(false);
		expect(heading()).toBe("Browsing · not saved");
		expect(isResting()).toBe(false);
		await click(view.getButton(/^Back to Page 2/));
		for (let i = 0; i < 10; i++) await flush();
		expect(isBrowsing(view)).toBe(false);
		expect(heading()).toBe("A Printed Report");
		expect(isResting()).toBe(true);
	});

	it("C9o: Contents lists the text's chapters; one browses to its page and saves only on Read here, one on an unlinked page browses with Back and writes nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		maps.unlinked.add(0);
		db.getBookChapters.mockResolvedValue([
			{ title: "Foreword", startWord: 300 },
			{ title: "Findings", startWord: 3 * WORDS_PER_PAGE + 40 },
		]);
		view = await openPdf("pdf-contents", { wordPosition: WORDS_PER_PAGE });
		const chapter = async (title: string) => {
			await click(view?.getButton("Contents and annotations") as HTMLElement);
			await click(buttonWith(title) as HTMLElement);
			for (let i = 0; i < 10; i++) await flush();
		};
		await click(view?.getButton("Contents and annotations") as HTMLElement);
		expect(buttonWith("Foreword")?.textContent).toBe("ForewordPage 1");
		expect(buttonWith("Findings")?.textContent).toBe("FindingsPage 4");
		await click(buttonWith("Findings") as HTMLElement);
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("4");
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
		await chapter("Foreword");
		expect(pageArea(view)?.dataset.page).toBe("1");
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
		await click(view.getButton(/^Back to/));
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(isBrowsing(view)).toBe(false);
		nothingSaved();
		await chapter("Findings");
		await click(view.getButton("Read here, save this place"));
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(3 * WORDS_PER_PAGE + 40);
		expect(db.getBookContent).not.toHaveBeenCalled();
	});

	it("LESE-289.3: the notes list shows the book's highlights; one browses to its page and saves only on Read here", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		const highlight = { id: "h1", bookId: "pdf-notes", startWord: 3 * WORDS_PER_PAGE + 40 };
		db.getHighlightsByBook.mockResolvedValue([
			{ ...highlight, endWord: highlight.startWord + 2, color: "blue", text: "a marked line" },
		] as never);
		view = await openPdf("pdf-notes", { wordPosition: WORDS_PER_PAGE });
		await click(view.getButton("Contents and annotations"));
		expect(buttonWith("Glossary")).toBeUndefined();
		await click(buttonWith("Highlights") as HTMLElement);
		await click(buttonWith("a marked line") as HTMLElement);
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("4");
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
		await click(view.getButton("Read here, save this place"));
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(highlight.startWord);
	});

	it("C9o: without a page map Contents lists no chapters", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		maps.isStored = false;
		maps.built = new Promise(() => {});
		db.getBookChapters.mockResolvedValue([{ title: "Foreword", startWord: 300 }]);
		view = await openPdf("pdf-contents-unmapped");
		expect(view.getButton("Contents and annotations").disabled, "its place is held").toBe(true);
		expect(db.getBookChapters).not.toHaveBeenCalled();
	});

	it("C9j: a page number outside the book says which pages exist and moves nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-goto-out");
		await click(view.getButton("Page 1 of 5, go to page"));
		const field = goToField(view);
		if (!field) throw new Error("no go-to field");
		for (const typed of ["9", "0", "2.5"]) {
			await typeInto(field, typed);
			await keyDown(field, "Enter");
			expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
				"This book has pages 1 to 5",
			);
			expect(field.getAttribute("aria-invalid")).toBe("true");
		}
		expect(pageArea(view)?.dataset.page).toBe("1");
		expect(isBrowsing(view)).toBe(false);
		await keyDown(field, "Escape");
		expect(goToField(view)).toBeNull();
		nothingSaved();
	});

	it("C9h: the slider's arrow keys step one page, shown and announced, as a jump with the way back", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-slider-keys");
		const slider = pageSlider(view);
		if (!slider) throw new Error("no page slider");
		expect(slider.getAttribute("aria-valuetext")).toBe("Page 1 of 5");
		slider.dataset.tabFocus = "";
		await keyDown(slider, "ArrowRight");
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(slider.getAttribute("aria-valuenow")).toBe("2");
		expect(slider.getAttribute("aria-valuetext")).toBe("Page 2 of 5");
		expect(view.container.querySelector("[aria-live]")?.textContent).toContain("Page 2 of 5");
		await keyDown(slider, "ArrowRight");
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("3");
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
	});

	it("C9h: after a tap on the slider an arrow key turns the page and saves it", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-slider-tapped");
		const slider = pageSlider(view);
		if (!slider) throw new Error("no page slider");
		await act(async () => {
			slider.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
			slider.focus();
		});
		await keyDown(slider, "ArrowRight");
		await act(async () => {
			slider.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
		});
		for (let i = 0; i < 20; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(isBrowsing(view)).toBe(false);
		expect(savedWords().at(-1)).toBe(WORDS_PER_PAGE);
	});

	it("C9h: a slider drag shows the page it is over and goes there only on release", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-slider-drag");
		const track = pageSlider(view)?.parentElement;
		if (!track) throw new Error("no page slider");
		track.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 20 }) as DOMRect;
		const pointer = (type: string, x: number) =>
			act(async () => {
				track.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						button: 0,
						pointerId: 2,
						clientX: x,
						clientY: 5,
					}),
				);
			});
		await pointer("pointerdown", 120);
		expect(track.className).toContain("py-5");
		await pointer("pointermove", 330);
		expect(view.container.querySelector(".reader-scrub-bubble")?.textContent).toBe("4 / 5");
		expect(pageArea(view)?.dataset.page).toBe("1");
		await pointer("pointerup", 330);
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("4");
		expect(view.container.querySelector(".reader-scrub-bubble")).toBeNull();
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
	});

	it("C9i: zooming, a new fit and a resize keep the page and write nothing; the fit is kept for the book", async () => {
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-zoom", { wordPosition: 2500 });
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		const fitWidth = page(view)?.style.width;
		await keyDown(window, "=", { ctrlKey: true });
		expect(area.dataset.zoom).toBe("125");
		expect(
			page(view)?.style.width,
			"a key zoom has no end to wait for: laid out at once (LESE-347)",
		).not.toBe(fitWidth);
		expect(page(view)?.parentElement?.style.transform).toContain("scale(1)");
		await click(view.getButton("Zoom in"));
		expect(area.dataset.zoom).toBe("150");
		await click(view.getButton("Zoom 150%, back to fit"));
		expect(area.dataset.zoom).toBe("100");
		expect(
			view.getButton("Zoom 100%, at fit").getAttribute("aria-disabled"),
			"at fit there is nothing to go back to, and the focus stays on the button",
		).toBe("true");
		await keyDown(window, "=", { metaKey: true });
		await keyDown(window, "0", { ctrlKey: true });
		expect(area.dataset.zoom).toBe("100");
		await click(view.getButton("Appearance"));
		const width = [
			...document.querySelectorAll<HTMLElement>(
				"[data-appearance-row=fit] button, [data-appearance-row=fit] [role=radio]",
			),
		].find((el) => el.textContent === "Width");
		if (!width) throw new Error("no Fit row");
		await click(width);
		await click(view.getButton("Appearance"));
		expect(area.dataset.zoom).toBe("100");
		viewport.width = 700;
		await act(async () => {
			for (const callback of resizeCallbacks) callback();
		});
		for (let i = 0; i < 20; i++) await flush();
		expect(area.dataset.page).toBe("2");
		expect(localStorage.getItem("lesefluss:page-fit:pdf-zoom")).toBe("width");
		nothingSaved();
	});

	it("C9z: the page view reopens at the book's last zoom; a new fit goes back to fit and forgets it", async () => {
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-zoom-kept", { wordPosition: 2500 });
		await click(view.getButton("Zoom in"));
		await click(view.getButton("Zoom in"));
		expect(pageArea(view)?.dataset.zoom).toBe("150");
		view.unmount();
		expect(localStorage.getItem("lesefluss:page-zoom:pdf-zoom-kept")).toBe("1.5");
		view = await openPdf("pdf-zoom-kept", { wordPosition: 2500 });
		const area = pageArea(view);
		expect(area?.dataset.zoom).toBe("150");
		expect(area?.dataset.page).toBe("2");
		expect(localStorage.getItem("lesefluss:page-zoom:pdf-other")).toBeNull();
		await click(view.getButton("Appearance"));
		const width = [
			...document.querySelectorAll<HTMLElement>(
				"[data-appearance-row=fit] button, [data-appearance-row=fit] [role=radio]",
			),
		].find((el) => el.textContent === "Width");
		if (!width) throw new Error("no Fit row");
		await click(width);
		await click(view.getButton("Appearance"));
		expect(area?.dataset.zoom).toBe("100");
		view.unmount();
		expect(localStorage.getItem("lesefluss:page-zoom:pdf-zoom-kept")).toBeNull();
		nothingSaved();
	});

	it("C12c: a turn from the drawing tools or a page key saves as the reader's own, and Done stays on that page (LESE-439.1)", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-draw-turns", { wordPosition: 0 });
		const shown = () => (view ? pageArea(view)?.dataset.page : undefined);
		const tool = (by: "prev" | "next") => {
			const found = document.querySelector<HTMLButtonElement>(`[data-testid=draw-${by}-page]`);
			if (!found) throw new Error(`no ${by} page tool`);
			return found;
		};
		await click(view.getButton("Draw on pages"));
		for (let i = 0; i < 5; i++) await flush();
		nothingSaved();
		const fingers = [100, 200].map((clientX, identifier) => ({
			identifier,
			clientX,
			clientY: 200,
		}));
		const twoFingers = (type: string, touches: typeof fingers) =>
			act(async () => {
				const event = new Event(type, { bubbles: true });
				Object.assign(event, { touches, changedTouches: fingers });
				page(view as Rendered)?.dispatchEvent(event);
			});
		await twoFingers("touchstart", fingers);
		await twoFingers("touchend", []);
		expect(document.body.textContent, "two fingers do not pause").not.toMatch(/paused/i);
		await click(tool("next"));
		expect(shown()).toBe("2");
		expect(
			document.querySelector("[data-testid=page-view-turning]"),
			"the page lies still at once for the next stroke",
		).toBeNull();
		expect(savedWords()).toEqual([WORDS_PER_PAGE]);
		await pressKey("ArrowRight");
		expect(shown()).toBe("3");
		expect(tool("next").disabled).toBe(true);
		await pressKey("ArrowRight");
		expect(shown(), "no end page over the drawing").toBe("3");
		await click(tool("prev"));
		expect(savedWords()).toEqual([1, 2, 1].map((page) => page * WORDS_PER_PAGE));
		expect(view.queryButton("Done"), "still drawing").not.toBeNull();
		await click(view.getButton("Done"));
		for (let i = 0; i < 5; i++) await flush();
		expect(shown()).toBe("2");
		expect(savedWords(), "Done itself saves nothing").toHaveLength(3);
		expect(
			db.markBookFinished,
			"page 3 of a text PDF is its end, drawing or not",
		).toHaveBeenCalledOnce();
	});

	it("C9k: fit Height and Original, Dark pages and more contrast keep the page and save no position", async () => {
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-look", { wordPosition: 2500 });
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		const option = (row: string, name: string) => {
			const found = [
				...document.querySelectorAll<HTMLElement>(
					`[data-appearance-row=${row}] button, [data-appearance-row=${row}] [role=radio]`,
				),
			].find((el) => el.textContent === name);
			if (!found) throw new Error(`no ${name} in ${row}`);
			return found;
		};
		await click(view.getButton("Appearance"));
		for (const fit of ["Height", "Original"]) {
			await click(option("fit", fit));
			expect(pageArea(view)?.dataset.page).toBe("2");
			expect(localStorage.getItem("lesefluss:page-fit:pdf-look")).toBe(fit.toLowerCase());
		}
		const button = (name: RegExp) => {
			const found = [...document.querySelectorAll("button")].find((b) =>
				name.test(b.textContent ?? ""),
			);
			if (!found) throw new Error(`no button ${name}`);
			return found;
		};
		await click(button(/^More page options/));
		await click(button(/^Page colours/));
		await click(option("page-colours", "Dark"));
		const thumb = document.querySelector<HTMLElement>("[role=slider][aria-label=Contrast]");
		await act(async () => {
			thumb?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		for (let i = 0; i < 5; i++) await flush();
		expect(db.setPageOptions).toHaveBeenCalledWith(
			"pdf-look",
			expect.objectContaining({ colours: "dark" }),
		);
		expect(db.setPageOptions).toHaveBeenLastCalledWith(
			"pdf-look",
			expect.objectContaining({ colours: "dark", contrast: 105 }),
		);
		expect(pageArea(view)?.dataset.page).toBe("2");
		nothingSaved();
	});
});

describe("a text PDF's pages in Scroll, Double and right to left (LESE-352)", () => {
	const host = (r: Rendered) =>
		r.container.querySelector<HTMLElement>("[data-testid=reader-pages]");

	it("Scroll shows the strip on the saved word's page, Single the page again; no write", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		setPageLayout("pdf-scroll", "scroll");
		view = await openPdf("pdf-scroll", { wordPosition: 2 * WORDS_PER_PAGE + 10 });
		expect(view.container.querySelector("[data-testid=reader-strip]")).not.toBeNull();
		expect(pageSlider(view)?.getAttribute("aria-valuenow")).toBe("3");
		await act(async () => setPageLayout("pdf-scroll", "single"));
		for (let i = 0; i < 10; i++) await flush();
		expect(view.container.querySelector("[data-testid=reader-strip]")).toBeNull();
		expect(host(view)?.dataset.page).toBe("3");
		nothingSaved();
	});

	it("Double pairs the pages and a turn saves the next spread's first word", async () => {
		const innerWidth = window.innerWidth;
		viewport.width = 1200;
		viewport.height = 800;
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
		try {
			pdf.open.mockResolvedValue(fakePdf(6));
			setPageLayout("pdf-double", "double");
			view = await openPdf("pdf-double", { wordPosition: 1 * WORDS_PER_PAGE + 10 });
			const shown = () => [
				host(view as Rendered)?.dataset.page,
				host(view as Rendered)?.dataset.spread,
			];
			expect(shown()).toEqual(["2", "2-3"]);
			nothingSaved();
			await click(view.getButton("Next page"));
			for (let i = 0; i < 20; i++) await flush();
			expect(shown()).toEqual(["4", "4-5"]);
			expect(savedWords().at(-1)).toBe(3 * WORDS_PER_PAGE);
		} finally {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
		}
	});

	it("right to left, the left key and the left third turn on, and the slider runs right to left", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-rtl", { pageOptions: '{"direction":"rtl","coverAlone":true}' });
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		await pressKey("ArrowLeft");
		expect(area.dataset.page).toBe("2");
		await tapAt(area, 20);
		expect(area.dataset.page).toBe("3");
		await pressKey("ArrowRight");
		expect(area.dataset.page).toBe("2");
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(1 * WORDS_PER_PAGE);
		const bar = pageSlider(view);
		if (!bar) throw new Error("no page slider");
		bar.dataset.tabFocus = "";
		await keyDown(bar, "ArrowLeft");
		for (let i = 0; i < 10; i++) await flush();
		expect(area.dataset.page, "the slider's left arrow goes on").toBe("3");
	});
});

describe("searching a PDF's text in Page view (LESE-289.2)", () => {
	/** The book's words `w0 w1 …`, with "needle" at the given words. */
	const bookOf = (wordCount: number, needles: number[]) =>
		WordIndex.build(
			Array.from({ length: wordCount }, (_, i) => (needles.includes(i) ? "needle" : `w${i}`)).join(
				" ",
			),
		);
	/** Each page's first words, as the book has them from the page's linked start. */
	const linkedLines = (needles: number[]) => async (index: number) => {
		const start = index * WORDS_PER_PAGE;
		const words = [0, 1, 2, 3].map((i) =>
			needles.includes(start + i) ? "needle" : `w${start + i}`,
		);
		return [{ top: 0.1, bottom: 0.15, text: words.join(" ") }];
	};
	async function openSearch(query: string) {
		await act(async () => {
			dispatchCommandKey(new KeyboardEvent("keydown", { key: "/", cancelable: true }));
		});
		await flush();
		const input = document.querySelector<HTMLInputElement>("input[aria-label='Search in book']");
		if (!input) throw new Error("no search field");
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, query);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		for (let i = 0; i < 5; i++) await flush();
		return [...document.querySelectorAll<HTMLButtonElement>("[data-testid=search-result]")];
	}
	const hitStatus = (r: Rendered) =>
		r.container.querySelector("[role=toolbar][aria-label='Search hits']")?.textContent ?? null;
	/** The hit boxes once the shown page's words have loaded, which waits for an idle moment. */
	async function marks(r: Rendered) {
		await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
		return [...r.container.querySelectorAll<HTMLElement>("[data-testid=page-search-hit]")];
	}
	afterEach(() => {
		db.loadBookWordIndex.mockResolvedValue(null);
	});

	it("lists hits by page, marks the current one, and jumps without saving until Read here", async () => {
		const needles = [2 * WORDS_PER_PAGE + 2, 3 * WORDS_PER_PAGE + 2];
		const renderer = fakePdf(5);
		renderer.textLines = linkedLines(needles);
		pdf.open.mockResolvedValue(renderer);
		db.loadBookWordIndex.mockResolvedValue(bookOf(5 * WORDS_PER_PAGE, needles) as never);
		view = await openPdf("pdf-search", { wordCount: 5 * WORDS_PER_PAGE, wordPosition: 1000 });
		const results = await openSearch("needle");
		expect(results.map((r) => r.textContent)).toEqual([
			expect.stringContaining("Page 3"),
			expect.stringContaining("Page 4"),
		]);
		await click(results[1]);
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("4");
		expect(hitStatus(view)).toContain("Hit 2 of 2");
		expect((await marks(view)).filter((m) => m.dataset.current !== undefined)).toHaveLength(1);
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
		await click(view.getButton("Next hit"));
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("3");
		expect(hitStatus(view)).toContain("Hit 1 of 2");
		expect((await marks(view)).length).toBeGreaterThan(0);
		nothingSaved();
		await click(view.getButton("Read here, save this place"));
		for (let i = 0; i < 20; i++) await flush();
		expect(savedWords().at(-1)).toBe(needles[0]);
	});

	it("opens a hit on an unlinked page at the nearest linked page, without a mark, and still steps on", async () => {
		const needles = [WORDS_PER_PAGE + 2, 3 * WORDS_PER_PAGE + 2];
		maps.unlinked.add(3);
		const renderer = fakePdf(5);
		renderer.textLines = linkedLines(needles);
		pdf.open.mockResolvedValue(renderer);
		db.loadBookWordIndex.mockResolvedValue(bookOf(5 * WORDS_PER_PAGE, needles) as never);
		view = await openPdf("pdf-search-unlinked", {
			wordCount: 5 * WORDS_PER_PAGE,
			wordPosition: 1000,
		});
		const results = await openSearch("needle");
		const label = results[1]?.textContent?.match(/Page (\d+)/)?.[1];
		expect(label).toBeDefined();
		expect(label).not.toBe("4");
		await click(results[1]);
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe(label);
		expect(hitStatus(view)).toContain("Hit 2 of 2");
		expect(await marks(view)).toHaveLength(0);
		nothingSaved();
		await click(view.getButton("Next hit"));
		for (let i = 0; i < 10; i++) await flush();
		expect(pageArea(view)?.dataset.page).toBe("2");
		expect(hitStatus(view)).toContain("Hit 1 of 2");
		expect((await marks(view)).length).toBeGreaterThan(0);
	});

	it("says a PDF without text has no searchable text", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-search-empty", { wordCount: 0 });
		const results = await openSearch("needle");
		expect(results).toHaveLength(0);
		expect(document.body.textContent).toContain("This book has no searchable text");
	});
});

describe("the reader's keys and palette commands on pages (LESE-440.1)", () => {
	const command = (id: string) => activeCommands().find((c) => c.id === id);
	const press = (key: string, mods: KeyboardEventInit = {}) =>
		act(async () => {
			dispatchCommandKey(new KeyboardEvent("keydown", { key, cancelable: true, ...mods }));
		});
	const CHAPTERS = [
		{ title: "Foreword", startWord: 0 },
		{ title: "Findings", startWord: 3 * WORDS_PER_PAGE },
	];
	const isContentsOpen = () => !!buttonWith("Findings");
	const isAaOpen = (r: Rendered) =>
		r.getButton("Appearance").getAttribute("aria-expanded") === "true";
	const settled = async () => {
		for (let i = 0; i < 10; i++) await flush();
	};
	async function withFullscreen(run: (isOn: () => boolean) => Promise<void>) {
		let element: Element | null = null;
		const change = async (next: Element | null) => {
			element = next;
			document.dispatchEvent(new Event("fullscreenchange"));
		};
		const api = {
			fullscreenEnabled: { value: true },
			fullscreenElement: { get: () => element },
			exitFullscreen: { value: () => change(null) },
		};
		for (const [key, descriptor] of Object.entries(api))
			Object.defineProperty(document, key, { configurable: true, ...descriptor });
		Object.defineProperty(document.documentElement, "requestFullscreen", {
			configurable: true,
			value: () => change(document.documentElement),
		});
		try {
			await run(() => element !== null);
		} finally {
			for (const key of Object.keys(api)) Reflect.deleteProperty(document, key);
			Reflect.deleteProperty(document.documentElement, "requestFullscreen");
		}
	}

	it("a opens Aa and c opens Contents, each only while no sheet holds the keys", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		db.getBookChapters.mockResolvedValue(CHAPTERS);
		view = await openPdf("pdf-keys");
		await press("a");
		expect(isAaOpen(view)).toBe(true);
		for (const id of ["reader.appearance", "reader.annotations", "reader.book-details"])
			expect(command(id), id).toBeUndefined();
		await press("c");
		expect(isContentsOpen()).toBe(false);
		await click(view.getButton("Appearance"));
		await press("c");
		expect(isContentsOpen()).toBe(true);
		await press("a");
		expect(isAaOpen(view)).toBe(false);
		nothingSaved();
	});

	it("the page is not free while the ambient sound mixer is open over it (LESE-441)", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-mixer");
		expect(command("reader.pause")).toBeDefined();
		await act(async () => command("reader.ambience-mixer")?.run());
		await settled();
		expect(command("reader.pause")).toBeUndefined();
	});

	it("f enters and leaves fullscreen, and Escape leaves it", async () => {
		await withFullscreen(async (isOn) => {
			pdf.open.mockResolvedValue(fakePdf(5));
			view = await openPdf("pdf-fullscreen");
			await press("f");
			expect(isOn()).toBe(true);
			expect(command("reader.fullscreen")?.title).toBe("Leave fullscreen");
			await press("f");
			expect(isOn()).toBe(false);
			await press("f");
			await press("Escape");
			expect(isOn()).toBe(false);
			nothingSaved();
		});
	});

	it("the palette offers Book details and the jumps, which browse and save nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		db.getBookChapters.mockResolvedValue(CHAPTERS);
		view = await openPdf("pdf-palette");
		const titles = activeCommands().map((c) => c.title);
		for (const title of [
			"Appearance",
			"Contents and annotations",
			"Search in book",
			"Bookmark here",
			"Book details",
			"Go to: Findings",
		])
			expect(titles).toContain(title);
		await act(async () => command("reader.chapter.1")?.run());
		await settled();
		expect(pageArea(view)?.dataset.page).toBe("4");
		nothingSaved();
		await act(async () => command("reader.book-details")?.run());
		expect(router.navigate).toHaveBeenCalledWith({ href: "/tabs/library/book/pdf-palette" });
	});

	it("while drawing none of them is on", async () => {
		await withFullscreen(async (isOn) => {
			pdf.open.mockResolvedValue(fakePdf(5));
			db.getBookChapters.mockResolvedValue(CHAPTERS);
			view = await openPdf("pdf-draw-keys");
			await click(view.getButton("Draw on pages"));
			await settled();
			for (const key of ["a", "c", "f"]) await press(key);
			expect(isOn()).toBe(false);
			expect(isContentsOpen()).toBe(false);
			expect(view.queryButton("Done"), "still drawing").not.toBeNull();
			await press("Escape");
			await pressKey("Escape");
			expect(view.queryButton("Done"), "Escape still ends the drawing").toBeNull();
		});
	});
});
