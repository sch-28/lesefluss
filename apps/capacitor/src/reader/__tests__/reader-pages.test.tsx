import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import { click, flush, type Rendered, render } from "../../test/render";
import type { PageRenderer } from "../pages/page-renderer";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(async () => ({ paginationStyle: "page" })),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
	getEntriesForBook: vi.fn(async () => []),
	getBookmarksByBook: vi.fn(async () => []),
	addBookmark: vi.fn(async () => {}),
	markBookFinished: vi.fn(async () => true),
}));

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
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: false, isSyncing: false }),
}));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light", customThemes: [], systemThemes: [] }),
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
				Back
			</button>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: vi.fn(async () => {}),
		onDevicePositionUpdate: () => () => {},
	}),
}));
vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));
vi.mock("../pages/page-source", async (importOriginal) => ({
	...(await importOriginal<object>()),
	pageSourceFor: (book: { wordCount: number }) => ({
		pageCount: book.wordCount / 1000,
		outline: [{ title: "Plates", page: 2 }],
	}),
}));

const pages = vi.hoisted(() => ({ open: vi.fn(), count: 3 }));
vi.mock("../pages/open-pages", () => ({ openBookPages: pages.open }));
const hint = vi.hoisted(() => ({ keep: vi.fn(async () => {}) }));
vi.mock("@/services/db/queries/page-books", async (importOriginal) => ({
	...(await importOriginal<object>()),
	keepPageDirectionHint: hint.keep,
}));

const drawn = vi.hoisted(() => ({ load: vi.fn(async (): Promise<object[]> => []) }));
vi.mock("@/services/db/queries/page-marks", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getPageMarksByBook: drawn.load,
}));

const replaced = vi.hoisted(() => ({ adopt: vi.fn(async (): Promise<string | null> => "same") }));
vi.mock("@/services/connectors/replaced-file", () => ({ adoptReplacedFile: replaced.adopt }));
const toasts = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast: toasts }));

const storage = vi.hoisted(() => ({
	connections: [] as {
		id: string;
		label: string;
		connectedHere: boolean;
		sharedBy?: string;
		sharedByConnectorId?: string;
	}[],
	matched: vi.fn(),
	fileMissing: vi.fn(async () => false),
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: storage.connections }) },
}));
vi.mock("@/services/connectors/streamed-book", async (importOriginal) => ({
	...(await importOriginal<object>()),
	isStorageFileMissing: storage.fileMissing,
	streamedBookFile: (_book: unknown, place: { connectorId: string; path: string }) => ({
		key: `stream:${place.connectorId}:${place.path}`,
		format: async () => "cbz",
		open: async () => ({ size: 0, read: async () => new Uint8Array() }),
		hold: () => () => {},
		matched: storage.matched,
	}),
}));
vi.mock("@/services/social/friends", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRelationships: () => ({
		data: { friends: [{ userId: "owen", name: "Owen", handle: "owen" }] },
	}),
}));

const { default: ReaderShell } = await import("../shell/reader-shell");
const { setPageLayout } = await import("@/services/page-layout");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	storage.connections = [];
	vi.clearAllMocks();
	db.getSettings.mockImplementation(async () => ({ paginationStyle: "page" }));
	localStorage.clear();
});

// Each test opens its own book: a session outlives its shell for the release grace.
async function openPageBook(
	id: string,
	file: { fileFormat: string; filePath: string | null } = { fileFormat: "pdf", filePath: null },
	{
		direction,
		row = {},
		renderer = {},
		at,
	}: { direction?: "rtl"; row?: object; renderer?: Partial<PageRenderer>; at?: number } = {},
): Promise<Rendered> {
	pages.open.mockImplementation(async () => ({
		pageCount: pages.count,
		direction,
		size: () => null,
		measure: () => new Promise(() => {}),
		draw: () => new Promise(() => {}),
		close: async () => {},
		...renderer,
	}));
	db.getBook.mockResolvedValue({
		id,
		title: "A Scanned Atlas",
		positionUnit: "page",
		...file,
		wordCount: 3000,
		wordPosition: 1500,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
		pageOptions: null,
		pageOptionsUpdatedAt: 0,
		...row,
	});
	const r = await render(<ReaderShell id={id} at={at} />);
	for (let i = 0; i < 20; i++) await flush();
	return r;
}

const placeholder = (r: Rendered) =>
	r.container.querySelector("[data-testid=page-placeholder-label]")?.textContent;

describe("a book of pages in the reader", () => {
	it("opens with its header, progress bar and page view, and loads no book text", async () => {
		view = await openPageBook("scan-open");
		expect(view.container.querySelector("h1")?.textContent).toBe("A Scanned Atlas");
		expect(placeholder(view)).toBe("Your place, page 2 of 3, is kept.");
		expect(view.container.querySelector("[data-testid=reader-pages]")?.textContent).toContain(
			"This file isn't on this device",
		);
		const slider = view.container.querySelector("[role=slider][aria-label='Page']");
		expect(slider?.getAttribute("aria-valuenow")).toBe("2");
		expect(slider?.getAttribute("aria-valuetext")).toBe("Page 2 of 3");
		expect(view.container.querySelector("[data-testid=reader-text]")).toBeNull();
		expect(db.getBookContent).not.toHaveBeenCalled();
		expect(db.loadBookWordIndex).not.toHaveBeenCalled();
	});

	it("offers no way to the classic reader in its menu", async () => {
		view = await openPageBook("scan-menu");
		await click(view.getButton("More actions"));
		const labels = [...document.querySelectorAll("button")].map((b) => b.textContent ?? "");
		expect(labels.some((l) => l.includes("Book details"))).toBe(true);
		expect(labels.some((l) => l.includes("classic reader"))).toBe(false);
	});

	it("jumps to a contents entry's page without saving; browsing, the bar's row shows and header back asks first", async () => {
		view = await openPageBook("scan-jump");
		await click(view.getButton("More actions"));
		const contents = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Contents"),
		);
		if (!contents) throw new Error("no Contents in the menu");
		await click(contents);
		const entry = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Plates"),
		);
		if (!entry) throw new Error("no contents entry");
		await click(entry);
		for (let i = 0; i < 10; i++) await flush();
		expect(placeholder(view)).toBe("Your place, page 3 of 3, is kept.");
		expect(db.updateBook).not.toHaveBeenCalled();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
		expect(db.getBookContent).not.toHaveBeenCalled();
		expect(view.container.querySelector("[data-browse-strip]")).toBeNull();
		expect(
			view.container.querySelector("[data-testid=browse-bar]")?.parentElement?.dataset.testid,
			"the row lies inside the bar it covers, over no line of the page",
		).toBe("reader-page-bar");
		expect(view.getButton("Back to Page 2 of 3, the saved place")).toBeTruthy();
		await click(view.getButton("Back"));
		const dialog = document.querySelector("[data-testid=leave-browse-dialog]");
		expect([...(dialog?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
			"Stay in the book",
			"Save Page 3 of 3",
			"Keep Page 2 of 3",
		]);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	it("LESE-9.1: opened at a search result's place, it browses there and keeps the saved page", async () => {
		view = await openPageBook("scan-at", undefined, { at: 2000 });
		expect(placeholder(view)).toBe("Your place, page 3 of 3, is kept.");
		expect(view.getButton("Back to Page 2 of 3, the saved place")).toBeTruthy();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
		expect(db.updateBook).not.toHaveBeenCalled();
		expect(localStorage.getItem("lesefluss:reader-view:scan-at")).toBeNull();
	});

	it("LESE-280: B and the ribbon toggle the shown page's bookmark, saving no place", async () => {
		view = await openPageBook("scan-bookmark");
		await act(async () => {
			dispatchCommandKey(new KeyboardEvent("keydown", { key: "b", cancelable: true }));
		});
		expect(db.addBookmark).toHaveBeenLastCalledWith({ bookId: "scan-bookmark", word: 1000 });
		await click(view.getButton("Bookmark"));
		for (let i = 0; i < 20; i++) await flush();
		expect(db.addBookmark).toHaveBeenCalledTimes(2);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	it("opens a comic's kept file, and a synced page book's whatever its row's format", async () => {
		for (const fileFormat of ["cbz", "txt"]) {
			const filePath = `originals/${fileFormat}-book.cbz`;
			view = await openPageBook(`comic-${fileFormat}`, { fileFormat, filePath });
			expect(pages.open).toHaveBeenLastCalledWith(expect.objectContaining({ key: filePath }));
			expect(view.container.textContent).not.toContain("This file isn't on this device");
			expect(view.container.textContent).not.toContain("These pages can't be shown");
			view.unmount();
			view = undefined;
		}
	});

	it("lists a file's own contents once it is open, dropping an entry past the book's pages", async () => {
		view = await openPageBook(
			"fxl-contents",
			{ fileFormat: "epub", filePath: "originals/f.epub" },
			{
				renderer: {
					outline: [
						{ title: "Opening", page: 0 },
						{ title: "Finale", page: 2 },
						{ title: "Beyond", page: 7 },
					],
				},
			},
		);
		await click(view.getButton("More actions"));
		const contents = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Contents"),
		);
		if (!contents) throw new Error("no Contents in the menu");
		await click(contents);
		const titles = [...document.querySelectorAll("button")].map((b) => b.textContent ?? "");
		expect(titles.some((t) => t.includes("Opening"))).toBe(true);
		expect(titles.some((t) => t.includes("Finale"))).toBe(true);
		expect(titles.some((t) => t.includes("Beyond"))).toBe(false);
		expect(titles.some((t) => t.includes("Plates"))).toBe(false);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	const nextPageSide = (r: Rendered) =>
		r.container
			.querySelector("[aria-label='Next page']")
			?.className.match(/\b(left|right)-1\b/)?.[1];
	const comic = { fileFormat: "cbz", filePath: "originals/m.cbz" };

	it("C10c: a manga opens right to left and keeps the file's hint once, writing no position", async () => {
		view = await openPageBook("manga-hint", comic, { direction: "rtl" });
		expect(nextPageSide(view)).toBe("left");
		expect(hint.keep).toHaveBeenCalledWith("manga-hint", "rtl");
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("C10c: a direction chosen for the book wins over the file's hint", async () => {
		const row = { pageOptions: '{"direction":"ltr","coverAlone":false}', pageOptionsUpdatedAt: 5 };
		view = await openPageBook("manga-chosen", comic, { direction: "rtl", row });
		expect(nextPageSide(view)).toBe("right");
		expect(hint.keep).not.toHaveBeenCalled();
	});

	it("LESE-339: turning a comic to its last page in Single saves it and finishes nothing", async () => {
		const size = { width: 600, height: 900 };
		view = await openPageBook("comic-tap-through", comic, {
			renderer: {
				size: () => size,
				measure: async () => size,
				draw: async (_index, scale) => ({
					element: document.createElement("canvas"),
					scale,
					release() {},
				}),
			},
		});
		await click(view.getButton("Next page"));
		for (let i = 0; i < 20; i++) await flush();
		expect(
			view.container.querySelector("[data-testid=reader-pages]")?.getAttribute("data-page"),
		).toBe("3");
		expect(db.writeReaderPosition).toHaveBeenCalled();
		expect(db.markBookFinished).not.toHaveBeenCalled();
	});

	it("C9z: Scroll shows the strip and Single the page again, on the same page, with no write", async () => {
		setPageLayout("strip-switch", "scroll");
		view = await openPageBook("strip-switch", comic);
		expect(view.container.querySelector("[data-testid=reader-strip]")).not.toBeNull();
		const slider = () => view?.container.querySelector("[role=slider][aria-label='Page']");
		expect(slider()?.getAttribute("aria-valuenow")).toBe("2");
		await act(async () => setPageLayout("strip-switch", "single"));
		for (let i = 0; i < 5; i++) await flush();
		expect(view.container.querySelector("[data-testid=reader-strip]")).toBeNull();
		expect(
			view.container.querySelector("[data-testid=reader-pages]")?.getAttribute("data-page"),
		).toBe("2");
		expect(slider()?.getAttribute("aria-valuenow")).toBe("2");
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	const strip = (r: Rendered) => r.container.querySelector("[data-testid=reader-strip]");
	const pageView = (r: Rendered) =>
		r.container.querySelector("[data-testid=reader-pages][data-page]");

	it("a comic with no layout of its own follows the text setting; one picked for the book stays", async () => {
		db.getSettings.mockImplementation(async () => ({ paginationStyle: "scroll" }));
		view = await openPageBook("follows-text", comic);
		expect(strip(view)).not.toBeNull();
		view.unmount();
		setPageLayout("picked-single", "single");
		view = await openPageBook("picked-single", comic);
		expect(strip(view)).toBeNull();
		expect(pageView(view)).not.toBeNull();
	});

	it("attaches no view until the settings say which layout, then only that one", async () => {
		let settle: (settings: { paginationStyle: string }) => void = () => {};
		db.getSettings.mockImplementation(() => new Promise((resolve) => (settle = resolve)));
		view = await openPageBook("waits-for-settings", comic);
		expect(strip(view)).toBeNull();
		expect(pageView(view)).toBeNull();
		await act(async () => settle({ paginationStyle: "scroll" }));
		for (let i = 0; i < 10; i++) await flush();
		expect(strip(view)).not.toBeNull();
		expect(pageView(view)).toBeNull();
	});

	it("opens in the default layout when the settings cannot be read", async () => {
		db.getSettings.mockImplementation(async () => {
			throw new Error("no settings");
		});
		view = await openPageBook("settings-failed", comic);
		for (let i = 0; i < 10; i++) await flush();
		expect(strip(view) ?? pageView(view)).not.toBeNull();
	});

	it("C10e: Double pairs the page, a phone in landscape too, upright it shows it alone, Single keeps it; no write", async () => {
		const room = { width: 1200, height: 800 };
		const resized: (() => void)[] = [];
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(callback: () => void) {
					resized.push(callback);
				}
				observe() {}
				disconnect() {}
			},
		);
		const sizes = ["clientWidth", "clientHeight"] as const;
		for (const key of sizes)
			Object.defineProperty(HTMLElement.prototype, key, {
				configurable: true,
				get: () => (key === "clientWidth" ? room.width : room.height),
			});
		const innerWidth = window.innerWidth;
		const resizeTo = async (width: number, height: number) => {
			room.width = width;
			room.height = height;
			Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
			await act(async () => {
				for (const callback of resized) callback();
			});
			for (let i = 0; i < 5; i++) await flush();
		};
		try {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
			const portrait = { width: 600, height: 900 };
			view = await openPageBook("double-switch", comic, {
				renderer: { size: () => portrait, measure: async () => portrait },
			});
			const host = () => view?.container.querySelector("[data-testid=reader-pages]");
			const shown = () => [host()?.getAttribute("data-page"), host()?.getAttribute("data-spread")];
			expect(shown()).toEqual(["2", null]);
			await act(async () => setPageLayout("double-switch", "double"));
			for (let i = 0; i < 5; i++) await flush();
			expect(shown()).toEqual(["2", "2-3"]);
			await resizeTo(400, 800);
			expect(shown()).toEqual(["2", null]);
			await resizeTo(915, 360);
			expect(shown()).toEqual(["2", "2-3"]);
			await resizeTo(1200, 800);
			expect(shown()).toEqual(["2", "2-3"]);
			await act(async () => setPageLayout("double-switch", "single"));
			for (let i = 0; i < 5; i++) await flush();
			expect(shown()).toEqual(["2", null]);
			expect(db.writeReaderPosition).not.toHaveBeenCalled();
			expect(db.updateBook).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
			for (const key of sizes) delete (HTMLElement.prototype as Partial<HTMLElement>)[key];
			Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
		}
	});

	it("refuses a file whose page count is not the book's, so no position lands on another page", async () => {
		pages.count = 2;
		view = await openPageBook("comic-short", { fileFormat: "cbz", filePath: "originals/s.cbz" });
		pages.count = 3;
		expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
			"These pages can't be shown. The file is damaged.",
		);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});
});

describe("a page book in the user's storage", () => {
	const inStorage = {
		row: { sourceConnectorId: "c1", sourcePath: "comics/atlas.cbz", deleted: false },
	};

	it("streams when its connection is set up here, and lets the file prove itself once its pages match", async () => {
		storage.connections = [{ id: "c1", label: "Bucket", connectedHere: true }];
		view = await openPageBook("stream-open", { fileFormat: "cbz", filePath: null }, inStorage);
		expect(pages.open).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: "stream:c1:comics/atlas.cbz#0" }),
		);
		expect(storage.matched).toHaveBeenCalled();
		expect(view.container.querySelector("[role=alert]")).toBeNull();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	const damaged = "These pages can't be shown. The file is damaged.";
	const shownError = (r: Rendered) => r.container.querySelector("[role=alert]")?.textContent;
	const shortFile = async (id: string, filePath: string | null, row = {}) => {
		storage.connections = [{ id: "c1", label: "Bucket", connectedHere: true }];
		pages.count = 2;
		try {
			return await openPageBook(
				id,
				{ fileFormat: "cbz", filePath },
				{ row: { ...inStorage.row, ...row } },
			);
		} finally {
			pages.count = 3;
		}
	};

	it("takes on a file replaced in the storage, says so once and shows it (LESE-437)", async () => {
		let finish = () => {};
		const isThrough = new Promise<void>((resolve) => {
			finish = resolve;
		});
		replaced.adopt.mockImplementationOnce(async () => {
			db.getBook.mockResolvedValue({
				...(await db.getBook()),
				wordCount: 2000,
				wordPosition: 1000,
				updatedAt: 2,
			});
			await isThrough;
			return "pages";
		});
		view = await shortFile("stream-replaced", null, { wordPosition: 2500 });
		pages.count = 2;
		// On a phone the new row is shown before the adopt is through.
		await view.queryClient.invalidateQueries();
		for (let i = 0; i < 10; i++) await flush();
		finish();
		for (let i = 0; i < 10; i++) await flush();
		pages.count = 3;
		expect(replaced.adopt).toHaveBeenCalledWith(
			"stream-replaced",
			{ connectorId: "c1", path: "comics/atlas.cbz" },
			{ pageCount: 2, size: 0, format: "cbz" },
		);
		expect(shownError(view)).toBeUndefined();
		const slider = view.container.querySelector("[role=slider][aria-label='Page']");
		expect(slider?.getAttribute("aria-valuetext")).toBe("Page 2 of 2");
		expect(toasts.info.mock.calls).toEqual([
			["This book's file changed in your storage. It now has 2 pages.", { duration: 6000 }],
		]);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	it("says a replaced file's drawings stayed on their page numbers (LESE-439.4)", async () => {
		const mark = {
			id: "m1",
			bookId: "stream-drawn",
			page: 1,
			kind: "pen",
			color: "blue",
			width: "thin",
			geom: '{"pts":[1,2,3,4]}',
			text: null,
			deleted: false,
			createdAt: 1,
			updatedAt: 1,
		};
		drawn.load.mockResolvedValue([mark]);
		replaced.adopt.mockResolvedValueOnce("pages");
		view = await shortFile("stream-drawn", null);
		for (let i = 0; i < 10; i++) await flush();
		drawn.load.mockResolvedValue([]);
		expect(toasts.info.mock.calls).toEqual([
			[
				expect.stringMatching(
					/^This book's file changed in your storage\. It now has .+\. Your drawings stayed on their page numbers\.$/,
				),
				{ duration: 6000 },
			],
		]);
	});

	it("stays damaged when the file cannot be the book's", async () => {
		replaced.adopt.mockResolvedValueOnce(null);
		view = await shortFile("stream-other", null);
		expect(shownError(view)).toBe(damaged);
		expect(toasts.info).not.toHaveBeenCalled();
	});

	it("still shows the copy kept here after another device took on the new file", async () => {
		view = await shortFile("kept-old", "originals/old.cbz");
		expect(shownError(view)).toBeUndefined();
		expect(replaced.adopt).not.toHaveBeenCalled();
	});

	it("says so, naming the connection, when it is not set up on this device", async () => {
		storage.connections = [{ id: "c1", label: "Bucket", connectedHere: false }];
		view = await openPageBook("stream-away", { fileFormat: "cbz", filePath: null }, inStorage);
		expect(view.text()).toContain("In your storage, not connected here");
		expect(view.text()).toContain("Set up Bucket on this device");
		expect(pages.open).not.toHaveBeenCalled();
	});

	it("offers Try again when the storage dropped, which opens the file afresh, and keeps the place", async () => {
		storage.connections = [{ id: "c1", label: "Bucket", connectedHere: true }];
		pages.open.mockRejectedValueOnce(new Error("SOURCE_UNREACHABLE"));
		db.getBook.mockClear();
		view = await openPageBook(
			"stream-drop",
			{ fileFormat: "cbz", filePath: null },
			{
				...inStorage,
				renderer: {},
			},
		);
		expect(view.container.querySelector("[role=alert]")?.textContent).toContain(
			"Check the connection",
		);
		await click(view.getButton("Try again"));
		for (let i = 0; i < 10; i++) await flush();
		expect(pages.open).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: "stream:c1:comics/atlas.cbz#1" }),
		);
		expect(view.container.querySelector("[role=alert]")).toBeNull();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});
});

describe("a copy of a page book in its owner's storage (LESE-368.7)", () => {
	const copy = {
		row: {
			isCopy: true,
			sourceConnectorId: null,
			sourcePath: null,
			copyConnectorId: "owen-c1",
			copyPath: "comics/atlas.cbz",
			copyOwnerId: "owen",
			copyConnectorLabel: "Owen's comics",
			copyPlaceWithheld: false,
			deleted: false,
		},
	};
	const sharedRow = {
		id: "row-9",
		label: "Owen's comics",
		connectedHere: true,
		sharedBy: "owen",
		sharedByConnectorId: "owen-c1",
	};

	it("streams from the connection her owner shared with her, once its file is found there", async () => {
		storage.connections = [sharedRow];
		view = await openPageBook("copy-open", { fileFormat: "cbz", filePath: null }, copy);
		expect(storage.fileMissing).toHaveBeenCalledWith(expect.objectContaining({ id: "copy-open" }), {
			connectorId: "row-9",
			path: "comics/atlas.cbz",
		});
		expect(pages.open).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: "stream:row-9:comics/atlas.cbz#0" }),
		);
	});

	it("reads nothing from someone else's connection with the same id", async () => {
		storage.connections = [{ ...sharedRow, id: "owen-c1", sharedBy: "mallory" }];
		view = await openPageBook("copy-foreign", { fileFormat: "cbz", filePath: null }, copy);
		expect(storage.fileMissing).not.toHaveBeenCalled();
		expect(pages.open).not.toHaveBeenCalled();
		expect(view.text()).not.toContain("not connected here");
	});

	it("reads nothing when the file is not at its place, and does not ask her to connect", async () => {
		storage.connections = [sharedRow];
		storage.fileMissing.mockResolvedValueOnce(true);
		view = await openPageBook("copy-gone", { fileFormat: "cbz", filePath: null }, copy);
		expect(pages.open).not.toHaveBeenCalled();
		expect(view.text()).not.toContain("not connected here");
		expect(view.text()).toContain("File not found in Owen's comics");
		expect(view.text()).toContain("Owen may have moved or removed it.");
		expect(view.queryButton("Get access")).toBeNull();
	});

	it("says it needs access to the owner's connection, with Get access, never a broken book (LESE-368.8)", async () => {
		storage.connections = [];
		view = await openPageBook("copy-locked", { fileFormat: "cbz", filePath: null }, copy);
		expect(pages.open).not.toHaveBeenCalled();
		expect(view.text()).toContain("Needs access to Owen's comics");
		expect(view.text()).toContain("Shared by Owen");
		expect(view.queryButton("Get access")).not.toBeNull();
	});

	it("says No longer shared for a withheld place, with no Get access (LESE-368.8)", async () => {
		const withheld = {
			row: {
				...copy.row,
				copyConnectorId: null,
				copyPath: null,
				copyOwnerId: null,
				copyPlaceWithheld: true,
			},
		};
		view = await openPageBook("copy-withheld", { fileFormat: "cbz", filePath: null }, withheld);
		expect(view.text()).toContain("No longer shared");
		expect(view.queryButton("Get access")).toBeNull();
	});

	it("looks for the file again on Try again (LESE-368.8)", async () => {
		storage.connections = [sharedRow];
		pages.open.mockRejectedValueOnce(new Error("SOURCE_UNREACHABLE"));
		view = await openPageBook(
			"copy-retry",
			{ fileFormat: "cbz", filePath: null },
			{ ...copy, renderer: {} },
		);
		expect(storage.fileMissing).toHaveBeenCalledTimes(1);
		await click(view.getButton("Try again"));
		for (let i = 0; i < 10; i++) await flush();
		expect(storage.fileMissing).toHaveBeenCalledTimes(2);
		expect(pages.open).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: "stream:row-9:comics/atlas.cbz#1" }),
		);
	});
});
