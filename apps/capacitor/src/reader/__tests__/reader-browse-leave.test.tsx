import { WordIndex } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import { click, flush, type Rendered, render } from "../../test/render";
import { RELEASE_GRACE_MS } from "../grace-registry";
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
	toggleBookmarkOnScreen: vi.fn(async () => {}),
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
const goBack = vi.hoisted(() => vi.fn());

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
	PageHeader: ({
		title,
		right,
		onBack,
	}: {
		title: string;
		right?: React.ReactNode;
		onBack?: () => void;
	}) => (
		<header>
			<button type="button" onClick={onBack}>
				Leave the book
			</button>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("@/components/app-shell/go-back", () => ({ goBack }));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/services/db/queries/page-books", async (importOriginal) => ({
	...(await importOriginal<object>()),
	setPageOptions: db.setPageOptions,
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

const savedWords = () =>
	(db.writeReaderPosition.mock.calls as unknown as [string, { wordPosition: number }][]).map(
		([, row]) => row.wordPosition,
	);
const nothingSaved = () => {
	expect(db.writeReaderPosition).not.toHaveBeenCalled();
	expect(db.updateBook).not.toHaveBeenCalled();
	expect(db.markBookFinished).not.toHaveBeenCalled();
};

const dialog = () => document.querySelector<HTMLElement>("[data-testid=leave-browse-dialog]");
const settle = async () => {
	for (let i = 0; i < 20; i++) await flush();
};
const isBrowsing = (r: Rendered) => r.container.querySelector("[data-testid=browse-bar]") !== null;
const browsingHeading = (r: Rendered) => r.container.querySelector("h1")?.textContent;

async function goToPage(r: Rendered, label: string, page: string) {
	await click(r.getButton(label));
	const field = r.container.querySelector<HTMLInputElement>("input[aria-label='Go to page']");
	if (!field) throw new Error("no go-to field");
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, page);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await act(async () => {
		field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
	});
	await settle();
}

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

describe("finishing and leaving a PDF (LESE-414.1)", () => {
	afterEach(() => {
		db.loadBookWordIndex.mockResolvedValue(null);
	});

	it("a one-page PDF with its end on screen at open is not finished; Mark as finished finishes it", async () => {
		setPageLayout("one-page-strip", "scroll");
		pdf.open.mockResolvedValue(fakePdf(1));
		view = await openPdf("one-page-strip", { wordCount: WORDS_PER_PAGE, wordPosition: 0 });
		expect(view.container.querySelector("[data-testid=reader-strip]")).not.toBeNull();
		await settle();
		expect(view.queryButton("Mark as finished")).not.toBeNull();
		nothingSaved();
		await click(view.getButton("Mark as finished"));
		await settle();
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		expect(view.queryButton("Mark as not finished")).not.toBeNull();
	});

	it("a one-page PDF in Page view is not finished by opening it either", async () => {
		pdf.open.mockResolvedValue(fakePdf(1));
		view = await openPdf("one-page-pages", { wordCount: WORDS_PER_PAGE, wordPosition: 0 });
		await settle();
		nothingSaved();
	});

	it("Mark as finished while browsing at the end saves the browsed end, and leaving asks nothing", async () => {
		setPageLayout("browse-finish", "scroll");
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("browse-finish", { wordCount: 3 * WORDS_PER_PAGE, wordPosition: 0 });
		await goToPage(view, "Page 1 of 3, go to page", "3");
		expect(isBrowsing(view)).toBe(true);
		nothingSaved();
		await click(view.getButton("Mark as finished"));
		await settle();
		expect(db.markBookFinished).toHaveBeenCalledTimes(1);
		expect(savedWords().at(-1)).toBe(2 * WORDS_PER_PAGE);
		expect(isBrowsing(view)).toBe(false);
		await click(view.getButton("Leave the book"));
		expect(dialog()).toBeNull();
		expect(goBack).toHaveBeenCalledTimes(1);
	});

	it("leaving after a browse that ended on the saved page asks nothing and saves nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("browse-back-home", { wordCount: 5 * WORDS_PER_PAGE, wordPosition: 1000 });
		await goToPage(view, "Page 1 of 5, go to page", "4");
		expect(isBrowsing(view)).toBe(true);
		expect(browsingHeading(view)).toBe("Browsing · not saved");
		await goToPage(view, "Page 4 of 5, go to page", "1");
		expect(isBrowsing(view)).toBe(true);
		await click(view.getButton("Leave the book"));
		expect(dialog()).toBeNull();
		expect(goBack).toHaveBeenCalledTimes(1);
		await settle();
		nothingSaved();
	});

	it("leaving from another page still asks, naming both pages", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("browse-asks", { wordCount: 5 * WORDS_PER_PAGE, wordPosition: 1000 });
		await goToPage(view, "Page 1 of 5, go to page", "4");
		await click(view.getButton("Leave the book"));
		expect([...(dialog()?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
			"Stay in the book",
			"Save Page 4 of 5",
			"Keep Page 1 of 5",
		]);
		const keep = [...(dialog()?.querySelectorAll("button") ?? [])].at(-1);
		expect(keep?.dataset.variant, "keeping the saved place is the default (LESE-416.1, D1)").toBe(
			"default",
		);
		expect(goBack).not.toHaveBeenCalled();
	});

	it("leaving from an unlinked page a jump showed asks, naming the page on screen", async () => {
		maps.unlinked.add(3);
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("browse-unlinked", { wordCount: 5 * WORDS_PER_PAGE, wordPosition: 1000 });
		await goToPage(view, "Page 1 of 5, go to page", "4");
		expect(isBrowsing(view)).toBe(true);
		await click(view.getButton("Leave the book"));
		expect([...(dialog()?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
			"Stay in the book",
			"Save Page 4 of 5",
			"Keep Page 1 of 5",
		]);
		const footer = dialog()?.querySelector("[data-slot=dialog-footer]");
		// Page labels outgrow one row of the dialog from the sm breakpoint up.
		expect(footer?.className).toContain("sm:flex-wrap");
		expect(goBack).not.toHaveBeenCalled();
	});

	it("a search jump inside a one-page PDF leaves without two identical choices", async () => {
		const renderer = fakePdf(1);
		renderer.textLines = async () => [{ top: 0.1, bottom: 0.15, text: "w0 w1 needle w3" }];
		pdf.open.mockResolvedValue(renderer);
		db.loadBookWordIndex.mockResolvedValue(
			WordIndex.build(
				Array.from({ length: 40 }, (_, i) => (i === 30 ? "needle" : `w${i}`)).join(" "),
			) as never,
		);
		view = await openPdf("one-page-search", { wordCount: 40, wordPosition: 0 });
		const results = await openSearch("needle");
		expect(results).toHaveLength(1);
		await click(results[0]);
		await settle();
		expect(isBrowsing(view)).toBe(true);
		await click(view.getButton("Leave the book"));
		expect(dialog()).toBeNull();
		expect(goBack).toHaveBeenCalledTimes(1);
		await settle();
		nothingSaved();
	});
});

describe("the hit counter after Back to the saved place (LESE-414.3)", () => {
	afterEach(() => {
		db.loadBookWordIndex.mockResolvedValue(null);
	});

	it("names the hit at or after the saved place, and steps on from there", async () => {
		const needles = [WORDS_PER_PAGE + 2, 2 * WORDS_PER_PAGE + 2, 3 * WORDS_PER_PAGE + 2];
		const renderer = fakePdf(5);
		renderer.textLines = async (index: number) => {
			const start = index * WORDS_PER_PAGE;
			const words = [0, 1, 2, 3].map((i) =>
				needles.includes(start + i) ? "needle" : `w${start + i}`,
			);
			return [{ top: 0.1, bottom: 0.15, text: words.join(" ") }];
		};
		pdf.open.mockResolvedValue(renderer);
		db.loadBookWordIndex.mockResolvedValue(
			WordIndex.build(
				Array.from({ length: 5 * WORDS_PER_PAGE }, (_, i) =>
					needles.includes(i) ? "needle" : `w${i}`,
				).join(" "),
			) as never,
		);
		view = await openPdf("hits-back", {
			wordCount: 5 * WORDS_PER_PAGE,
			wordPosition: 2 * WORDS_PER_PAGE + 100,
		});
		const hitStatus = () =>
			view?.container.querySelector("[role=toolbar][aria-label='Search hits']")?.textContent ??
			null;
		const results = await openSearch("needle");
		await click(results[0]);
		await settle();
		expect(hitStatus()).toContain("Hit 1 of 3");
		await click(view.getButton(/^Back to Page 3/));
		await settle();
		expect(isBrowsing(view)).toBe(false);
		expect(hitStatus()).toContain("Hit 3 of 3");
		await click(view.getButton("Next hit"));
		await settle();
		expect(hitStatus()).toContain("Hit 3 of 3");
		expect(
			view.container.querySelector("[data-testid=reader-pages]")?.getAttribute("data-page"),
		).toBe("4");
		await click(view.getButton("Previous hit"));
		await settle();
		expect(hitStatus()).toContain("Hit 2 of 3");
		nothingSaved();
	});
});
