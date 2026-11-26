import type React from "react";
import { act } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import type { PageRenderer, PageSize } from "../pages/page-renderer";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(async () => ({})),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
	getEntriesForBook: vi.fn(async () => []),
	getBookmarksByBook: vi.fn(async () => []),
}));
const pdf = vi.hoisted(() => ({ open: vi.fn(), drawn: [] as number[] }));
const telemetry = vi.hoisted(() => ({ failed: vi.fn() }));
const router = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: false, isSyncing: false }),
}));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light", isEinkMode: false }),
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
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => router,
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
vi.mock("../pages/pdf-pages", async (importOriginal) => ({
	...(await importOriginal<object>()),
	openPdfPages: pdf.open,
}));

const { default: LabsReaderShell } = await import("../shell/labs-reader-shell");
const { PagesOpenFailure } = await import("../pages/page-errors");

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
			constructor(callback: () => void) {
				resizeCallbacks.push(callback);
			}
			observe() {}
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
afterAll(() => {
	vi.unstubAllGlobals();
	delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
	delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
	pdf.drawn.length = 0;
	resizeCallbacks.length = 0;
	viewport.width = 400;
	viewport.height = 600;
});

async function openPdf(id: string, wordCount = 5000): Promise<Rendered> {
	db.getBook.mockResolvedValue({
		id,
		title: "A Printed Report",
		fileFormat: "pdf",
		filePath: `books/${id}.pdf`,
		wordCount,
		wordPosition: 1234,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
	});
	const r = await render(<LabsReaderShell id={id} isPageView />);
	for (let i = 0; i < 20; i++) await flush();
	return r;
}

const page = (r: Rendered) =>
	r.container.querySelector<HTMLElement>("[data-testid=page-view-page]");
const pageArea = (r: Rendered) =>
	r.container.querySelector<HTMLElement>("[data-testid=labs-reader-pages]");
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
	});
};
const keyUp = (key: string) =>
	act(async () => {
		window.dispatchEvent(new KeyboardEvent("keyup", { key }));
	});
const nothingSaved = () => {
	expect(db.writeReaderPosition).not.toHaveBeenCalled();
	expect(db.updateBook).not.toHaveBeenCalled();
};

describe("a PDF's pages in the new reader", () => {
	it("opens on the first page, named for screen readers, with the reader's header and no word controls", async () => {
		pdf.open.mockResolvedValue(fakePdf(3));
		view = await openPdf("pdf-open");
		expect(pdf.open).toHaveBeenCalledWith("books/pdf-open.pdf");
		expect(page(view)?.getAttribute("aria-label")).toBe("Page 1 of 3");
		expect(page(view)?.dataset.status).toBe("drawn");
		expect(view.container.querySelector("h1")?.textContent).toBe("A Printed Report");
		expect(view.queryButton("Appearance")).not.toBeNull();
		expect(view.queryButton(/Listen|RSVP|Bookmark|Search/)).toBeNull();
		expect(db.getBookContent).not.toHaveBeenCalled();
		nothingSaved();
	});

	it("turns with the buttons, keys and tap thirds, and saves nothing", async () => {
		pdf.open.mockResolvedValue(fakePdf(5));
		view = await openPdf("pdf-turn");
		const area = pageArea(view);
		if (!area) throw new Error("no page view");
		await click(view.getButton("Next page"));
		expect(area.dataset.page).toBe("2");
		await keyUp("ArrowRight");
		expect(area.dataset.page).toBe("3");
		await keyUp("End");
		expect(area.dataset.page).toBe("5");
		await tapAt(area, 20);
		expect(area.dataset.page).toBe("4");
		await click(view.getButton("Previous page"));
		expect(area.dataset.page).toBe("3");
		await flush();
		nothingSaved();
	});

	it("writes nothing on a resize, and comes back to its page in this run", async () => {
		pdf.open.mockResolvedValue(fakePdf(4));
		view = await openPdf("pdf-resize");
		await click(view.getButton("Next page"));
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
		view = await openPdf("pdf-resize");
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
		expect(router.navigate).toHaveBeenCalledWith({
			to: "/tabs/reader/$id",
			params: { id: "pdf-locked" },
		});
	});

	it("a scan without text offers no text to read", async () => {
		pdf.open.mockRejectedValue(new PagesOpenFailure("damaged"));
		view = await openPdf("pdf-scan", 0);
		expect(view.queryButton("Read as text")).toBeNull();
	});

	it("a page that fails to draw says so in place and draws again on Retry", async () => {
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
		await click(view.getButton("Retry"));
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
		for (let i = 0; i < 30; i++) await keyUp("ArrowRight");
		expect(pageArea(view)?.dataset.page).toBe("31");
		view.unmount();
		view = await openPdf("pdf-fast");
		expect(pageArea(view)?.dataset.page).toBe("31");
		nothingSaved();
	});
});
