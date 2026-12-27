import { WordIndex } from "@lesefluss/core";
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Highlight } from "@/services/db/schema";
import { render } from "../../../test/render";
import type { PageLine } from "../page-content";
import { usePageHighlightBar } from "../page-highlight-bar";
import { bookWordsOf, openedAt, usePageHighlights } from "../page-highlights";
import type { PageRenderer } from "../page-renderer";
import { createPageText, type PageText } from "../page-text";
import { clientRectsOf, type PageSelection } from "../page-text-layer";
import type { PageWord } from "../page-words";

const db = vi.hoisted(() => ({
	highlights: [] as Highlight[],
	add: vi.fn(),
	update: vi.fn(),
	remove: vi.fn(),
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useHighlights: () => ({ data: db.highlights }),
		useAddHighlight: () => ({ mutate: db.add }),
		useUpdateHighlight: () => ({ mutate: db.update }),
		useDeleteHighlight: () => db.remove,
	},
}));

vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../../test/overlay-mocks")).drawerModule,
}));

afterEach(() => {
	db.highlights = [];
	db.add.mockReset();
	db.update.mockReset();
	db.remove.mockReset();
});

const line = (top: number, text: string): PageLine => ({
	top,
	bottom: top + 0.05,
	text,
	runs: [{ text, rect: { x: 0.1, y: top, width: text.length / 100, height: 0.05 } }],
});

/** Page 0: a running header the book has not ("Page 1"), then book words 3-5; page 1 holds 6-7. */
async function linkedText(): Promise<{ text: PageText; page0: readonly PageWord[] }> {
	const index = WordIndex.build("Intro words here. Alpha beta gamma. Delta epsilon.", 2);
	const map = { starts: [3, 6], status: ["lead", "lead"] } as never;
	const pages = [
		[line(0.05, "Page 1"), line(0.1, "Alpha beta gamma.")],
		[line(0.1, "Delta epsilon.")],
	];
	const file = {
		pageCount: 2,
		size: () => ({ width: 600, height: 800 }),
		measure: async () => ({ width: 600, height: 800 }),
		draw: async () => {
			throw new Error("not drawn");
		},
		close: async () => {},
		textLines: async (page: number) => pages[page] ?? [],
	} as PageRenderer;
	const text = createPageText(file, {
		bookId: "b",
		rotation: 0,
		lang: "en",
		version: 2,
		book: { index, map },
	}) as PageText;
	const page0 = await text.load(0);
	await text.load(1);
	return { text, page0 };
}

const row = (startWord: number, endWord: number, color = "blue") =>
	({ id: "h1", bookId: "b", startWord, endWord, color, note: null, text: "x" }) as Highlight;

describe("a page's words as book words", () => {
	it("a run linked at both ends is the book words it holds; an unlinked end is none", async () => {
		const { page0 } = await linkedText();
		expect(bookWordsOf(page0, 2, 4)).toEqual({ start: 3, end: 5 });
		expect(bookWordsOf(page0, 3, 3)).toEqual({ start: 4, end: 4 });
		expect(bookWordsOf(page0, 1, 3)).toBeNull();
	});

	it("a tap on a highlighted word opens the highlight's words on that page, whole or cut by the page", async () => {
		const { text, page0 } = await linkedText();
		expect(openedAt(page0, 0, 3, [row(4, 5)])).toEqual({
			page: 0,
			anchor: 3,
			focus: 4,
			opened: { id: "h1", words: { start: 4, end: 5 }, isWhole: true },
		});
		const across = openedAt(page0, 0, 4, [row(5, 7)]);
		expect(across).toMatchObject({ anchor: 4, focus: 4, opened: { isWhole: false } });
		expect(openedAt(text.words(1) ?? [], 1, 0, [row(5, 7)])?.opened?.isWhole).toBe(false);
		expect(openedAt(page0, 0, 2, [row(4, 5)])).toBeNull();
	});
});

function barOf(text: PageText, words: readonly PageWord[], selection: PageSelection) {
	const shown: { current: ReturnType<typeof usePageHighlightBar> | null } = { current: null };
	const onClose = vi.fn();
	function Bar() {
		shown.current = usePageHighlightBar(text, selection, words, onClose);
		return shown.current.drawer;
	}
	return { shown, onClose, Bar };
}

describe("a page selection's highlight", () => {
	it("saves the book words the selection holds, as the text view saves the same words", async () => {
		const { text, page0 } = await linkedText();
		const { shown, Bar } = barOf(text, page0, { page: 0, anchor: 2, focus: 4 });
		await render(<Bar />);
		expect(shown.current?.toolbar.unsavableHint).toBeUndefined();
		expect(shown.current?.toolbar.step).toBe("actions");
		await act(async () => shown.current?.toolbar.onHighlight());
		expect(db.add).toHaveBeenCalledTimes(1);
		expect(db.add.mock.calls[0][0]).toMatchObject({
			bookId: "b",
			startWord: 3,
			endWord: 5,
			color: "yellow",
			text: "Alpha beta gamma.",
		});
	});

	it("a handle let go on an opened highlight resizes it to the words it then holds, once", async () => {
		const { text, page0 } = await linkedText();
		db.highlights = [row(4, 5)];
		const opened = openedAt(page0, 0, 3, db.highlights) as PageSelection;
		let select: (next: PageSelection) => void = () => {};
		function Bar() {
			const [selection, setSelection] = useState(opened);
			select = setSelection;
			usePageHighlightBar(text, selection, page0, vi.fn());
			return null;
		}
		await render(<Bar />);
		// The start handle dragged onto "Alpha", as PageSelectionBar reports it: the end stays fixed.
		await act(async () => select({ page: 0, anchor: 4, focus: 2, moving: true }));
		expect(db.update).not.toHaveBeenCalled();
		await act(async () => select({ page: 0, anchor: 4, focus: 2, moving: false }));
		expect(db.update).toHaveBeenCalledTimes(1);
		expect(db.update).toHaveBeenLastCalledWith(
			expect.objectContaining({
				id: "h1",
				data: expect.objectContaining({ startWord: 3, endWord: 5, text: "Alpha beta gamma." }),
			}),
		);
		expect(db.add).not.toHaveBeenCalled();
	});

	it("is unavailable with its reason where the page's words are not linked to the book's", async () => {
		const { text, page0 } = await linkedText();
		const { shown, Bar } = barOf(text, page0, { page: 0, anchor: 0, focus: 3 });
		await render(<Bar />);
		expect(shown.current?.toolbar.unsavableHint).toBe(
			"This part of the page isn't linked to the book's text",
		);
		await act(async () => shown.current?.toolbar.onHighlight());
		expect(db.add).not.toHaveBeenCalled();
	});

	it("an opened highlight is recoloured, noted and deleted, not saved again", async () => {
		const { text, page0 } = await linkedText();
		db.highlights = [row(4, 5)];
		const opened = openedAt(page0, 0, 3, db.highlights) as PageSelection;
		const { shown, onClose, Bar } = barOf(text, page0, opened);
		await render(<Bar />);
		expect(shown.current?.toolbar.step).toBe("styled");
		expect(shown.current?.toolbar.selectedColor).toBe("blue");
		await act(async () => shown.current?.toolbar.onColorChange("pink"));
		expect(db.update).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: "h1", data: expect.objectContaining({ color: "pink" }) }),
		);
		await act(async () => shown.current?.toolbar.onNote());
		expect(shown.current?.isNoteOpen).toBe(true);
		const field = document.querySelector<HTMLTextAreaElement>("textarea[aria-label=Note]");
		if (!field) throw new Error("no note field");
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
				field,
				"see p. 4",
			);
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const done = [...document.querySelectorAll("button")].find((b) => b.textContent === "Done");
		await act(async () => done?.click());
		expect(db.update).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: "h1", data: expect.objectContaining({ note: "see p. 4" }) }),
		);
		expect(shown.current?.isNoteOpen).toBe(false);
		await act(async () => shown.current?.toolbar.onDelete());
		expect(db.remove).toHaveBeenCalledWith({ id: "h1", bookId: "b", hasNote: false });
		expect(onClose).toHaveBeenCalled();
		expect(db.add).not.toHaveBeenCalled();
	});
});

describe("the book's highlights on a page", () => {
	function Layer({ text, page }: { text: PageText; page: number }) {
		const layer = usePageHighlights(text, { current: null }, null);
		return <>{layer?.over(page)}</>;
	}

	it("are drawn over their words in their colour, one box per line run", async () => {
		const { text } = await linkedText();
		db.highlights = [row(3, 5, "orange")];
		const view = await render(<Layer text={text} page={0} />);
		const boxes = view.container.querySelectorAll<HTMLElement>("[data-testid=page-highlight]");
		expect(boxes).toHaveLength(1);
		expect(boxes[0].dataset.color).toBe("orange");
		expect(boxes[0].style.top).toBe("10%");
	});

	it("two highlights of one colour on a line stay two boxes, the word between them unmarked", async () => {
		const { text } = await linkedText();
		db.highlights = [
			{ ...row(3, 3, "yellow"), id: "a" },
			{ ...row(5, 5, "yellow"), id: "b" },
		];
		const view = await render(<Layer text={text} page={0} />);
		expect(view.container.querySelectorAll("[data-testid=page-highlight]")).toHaveLength(2);
	});

	it("a tap on a highlighted word opens it; a tap on another word opens nothing", async () => {
		const { text } = await linkedText();
		db.highlights = [row(4, 5)];
		const host = document.createElement("div");
		const surface = document.createElement("div");
		surface.dataset.textSurface = "0";
		surface.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
		host.append(surface);
		const open = vi.fn();
		let tapAt: ((at: { x: number; y: number }) => boolean) | undefined;
		function Taps() {
			tapAt = usePageHighlights(text, { current: host }, open)?.tapAt;
			return null;
		}
		await render(<Taps />);
		const [beta] = clientRectsOf(host, text, 0, 3);
		expect(tapAt?.({ x: beta.x + 1, y: beta.y + 1 })).toBe(true);
		expect(open).toHaveBeenCalledWith(expect.objectContaining({ anchor: 3, focus: 4 }));
		const [alpha] = clientRectsOf(host, text, 0, 2);
		open.mockClear();
		expect(tapAt?.({ x: alpha.x + 1, y: alpha.y + 1 })).toBe(false);
		expect(open).not.toHaveBeenCalled();
	});

	it("a highlight across the page break shows on both pages", async () => {
		const { text } = await linkedText();
		db.highlights = [row(5, 6)];
		for (const page of [0, 1]) {
			const view = await render(<Layer text={text} page={page} />);
			expect(view.container.querySelectorAll("[data-testid=page-highlight]")).toHaveLength(1);
			view.unmount();
		}
	});
});
