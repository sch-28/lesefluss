import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import { click, flush, type Rendered, render } from "../../test/render";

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
	getBookmarksByBook: vi.fn(async () => []),
	toggleBookmarkOnScreen: vi.fn(async () => {}),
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
	useTheme: () => ({ theme: "light" }),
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
	pageSourceFor: () => ({ pageCount: 3, outline: [{ title: "Plates", page: 2 }] }),
}));

const pages = vi.hoisted(() => ({ open: vi.fn(), count: 3 }));
vi.mock("../pages/open-pages", () => ({ openBookPages: pages.open }));

const { default: LabsReaderShell } = await import("../shell/labs-reader-shell");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

// Each test opens its own book: a session outlives its shell for the release grace.
async function openPageBook(
	id: string,
	file: { fileFormat: string; filePath: string | null } = { fileFormat: "pdf", filePath: null },
): Promise<Rendered> {
	pages.open.mockImplementation(async () => ({
		pageCount: pages.count,
		size: () => null,
		measure: () => new Promise(() => {}),
		draw: () => new Promise(() => {}),
		close: async () => {},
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
	});
	const r = await render(<LabsReaderShell id={id} />);
	for (let i = 0; i < 20; i++) await flush();
	return r;
}

const placeholder = (r: Rendered) =>
	r.container.querySelector("[data-testid=page-placeholder-label]")?.textContent;

describe("a book of pages in the labs reader", () => {
	it("opens with its header, progress bar and page view, and loads no book text", async () => {
		view = await openPageBook("scan-open");
		expect(view.container.querySelector("h1")?.textContent).toBe("A Scanned Atlas");
		expect(placeholder(view)).toBe("Your place, page 2 of 3, is kept.");
		expect(view.container.querySelector("[data-testid=labs-reader-pages]")?.textContent).toContain(
			"This file isn't on this device",
		);
		const slider = view.container.querySelector("[role=slider][aria-label='Page']");
		expect(slider?.getAttribute("aria-valuenow")).toBe("2");
		expect(slider?.getAttribute("aria-valuetext")).toBe("Page 2 of 3");
		expect(view.container.querySelector("[data-testid=labs-reader-text]")).toBeNull();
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

	it("jumps to a contents entry's page without saving; browsing, the strip shows and header back asks first", async () => {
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
		expect(view.container.querySelector("[data-browse-strip]")).not.toBeNull();
		expect(view.getButton("Back to Page 2 of 3, the saved place")).toBeTruthy();
		await click(view.getButton("Back"));
		const dialog = document.querySelector("[data-testid=leave-browse-dialog]");
		expect(dialog?.textContent).toContain(
			"You are browsing at Page 3 of 3. Your saved place is Page 2 of 3.",
		);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	it("LESE-280: B and the ribbon toggle the shown page's bookmark, saving no place", async () => {
		view = await openPageBook("scan-bookmark");
		await act(async () => {
			dispatchCommandKey(new KeyboardEvent("keydown", { key: "b", cancelable: true }));
		});
		expect(db.toggleBookmarkOnScreen).toHaveBeenLastCalledWith("scan-bookmark", 1000, 1999);
		await click(view.getButton("Bookmark"));
		for (let i = 0; i < 20; i++) await flush();
		expect(db.toggleBookmarkOnScreen).toHaveBeenCalledTimes(2);
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
	});

	it("opens a comic's kept file, and a synced page book's whatever its row's format", async () => {
		for (const fileFormat of ["cbz", "txt"]) {
			const filePath = `originals/${fileFormat}-book.cbz`;
			view = await openPageBook(`comic-${fileFormat}`, { fileFormat, filePath });
			expect(pages.open).toHaveBeenLastCalledWith(filePath);
			expect(view.container.textContent).not.toContain("This file isn't on this device");
			expect(view.container.textContent).not.toContain("These pages can't be shown");
			view.unmount();
			view = undefined;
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
