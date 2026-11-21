import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
}));
const font = vi.hoisted(() => ({ resolve: () => {}, load: vi.fn() }));

vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/pages/reader/reader-font", () => ({ loadReaderFont: font.load }));

const { default: LabsReaderShell } = await import("../shell/labs-reader-shell");
const { peekRenderer } = await import("../book-renderer");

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
	db.getBook.mockResolvedValue({ id: bookId, title: "Two Chapters", wordPosition: 5 });
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", readerFontSize: 18 });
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

const sectionEl = (r: Rendered) => r.container.querySelector<HTMLElement>(".lf-section");

async function openReady(): Promise<Rendered> {
	const r = await settle(await render(<LabsReaderShell id={bookId} />));
	font.resolve();
	return settle(r);
}

describe("the labs reader shell", () => {
	it("waits for the reader font, then shows the section holding the stored word", async () => {
		const r = await settle(await render(<LabsReaderShell id={bookId} />));
		view = r;
		expect(font.load).toHaveBeenCalledWith("sans");
		expect(sectionEl(r)).toBeNull();

		font.resolve();
		await settle(r);
		expect(sectionEl(r)?.textContent).toBe(two);
		expect(r.text()).not.toContain("Chapter one");
		expect(r.getButton("Previous section")).toBeTruthy();
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("keeps the renderer, its DOM and the section the user moved to across an unmount and remount", async () => {
		const first = await openReady();
		await click(first.getButton("Previous section"));
		const node = sectionEl(first);
		expect(node?.textContent).toBe(`${one}\n\n`);
		first.unmount();

		view = await settle(await render(<LabsReaderShell id={bookId} />));
		font.resolve();
		await settle(view);
		expect(sectionEl(view)).toBe(node);
		const key = `${bookId}:${text.length}:${markup.length}`;
		expect(view.getButton("Previous section").disabled).toBe(true);
		expect(peekRenderer(key)?.renderCount).toBe(2);
	});

	it("keeps the renderer when the new mount attaches before the old one cleans up", async () => {
		const first = await openReady();
		await click(first.getButton("Previous section"));
		const node = sectionEl(first);

		view = await settle(await render(<LabsReaderShell id={bookId} />));
		font.resolve();
		await settle(view);
		first.unmount();
		await settle(view);
		expect(sectionEl(view)).toBe(node);
		expect(view.container.contains(node ?? null)).toBe(true);
		const key = `${bookId}:${text.length}:${markup.length}`;
		expect(view.getButton("Previous section").disabled).toBe(true);
		expect(peekRenderer(key)?.renderCount).toBe(2);
	});

	it("moves between sections and starts the new one at its top", async () => {
		view = await openReady();
		const scroller = view.container.querySelector<HTMLElement>("[data-testid=labs-reader]");
		if (!scroller) throw new Error("no scroller");
		const scrollTo = vi.spyOn(scroller, "scrollTo");
		await click(view.getButton("Previous section"));
		expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
		expect(sectionEl(view)?.textContent).toBe(`${one}\n\n`);
		expect(view.getButton("Previous section").disabled).toBe(true);
	});

	it("says so when the book has no text", async () => {
		db.getBookContent.mockResolvedValue({ bookId, content: "", markup: null });
		view = await openReady();
		expect(view.text()).toContain("This book has no text to show.");
		expect(view.getButton("Use the classic reader")).toBeTruthy();
	});

	it("says the text failed to load, not that there is none, when the load fails", async () => {
		db.getBookContent.mockRejectedValue(new Error("db closed"));
		view = await openReady();
		expect(view.text()).toContain("This book's text could not be loaded.");
		expect(view.text()).not.toContain("no text to show");
	});
});
