import { wordPos } from "@lesefluss/core";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book, Highlight } from "@/services/db/schema";
import { render } from "../../test/render";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";
import type { ShownSelection } from "../input/selection";
import { SelectionBar } from "../shell/selection-bar";
import { type MarksView, selectionSpans } from "../shell/selection-marks";

const db = vi.hoisted(() => ({ highlights: [] as Highlight[], update: vi.fn(), add: vi.fn() }));
const copySelection = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@/pages/reader/copy-selection", () => ({ copySelection }));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useHighlights: () => ({ data: db.highlights }),
		useAddHighlight: () => ({ mutate: db.add }),
		useUpdateHighlight: () => ({ mutate: db.update }),
		useDeleteHighlight: () => vi.fn(),
	},
}));
vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));

afterEach(() => {
	db.highlights = [];
	db.update.mockReset();
	db.add.mockReset();
	copySelection.mockClear();
	vi.restoreAllMocks();
});

const text = "alpha beta gamma delta epsilon";
const model = modelOf(
	text,
	markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
);
const book = { id: "b", language: "en" } as Book;
const row = (startWord: number, endWord: number) =>
	({ id: "h1", bookId: "b", startWord, endWord, color: "yellow", note: null }) as Highlight;

function stubView(rects: () => DOMRect[]) {
	const moved = new Set<() => void>();
	const view = {
		input: { clearSelection: vi.fn(), grab: vi.fn() },
		rectsFor: rects,
		decorations: { set: vi.fn() },
		onMoved: (listener: () => void) => {
			moved.add(listener);
			return () => void moved.delete(listener);
		},
	};
	const move = () =>
		act(() => {
			for (const listener of moved) listener();
		});
	return { view, asMarks: view as unknown as MarksView, move };
}

const host = () => {
	const el = document.createElement("div");
	el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
	return { current: el };
};

const bar = (view: MarksView, selection: ShownSelection) => (
	<SelectionBar
		book={book}
		model={model}
		selection={selection}
		view={view}
		hostRef={host()}
		onAddToGlossary={() => {}}
		dictionary={{ onSearch: () => {} }}
	/>
);

const span = (startWord: number, endWord: number) => ({
	startWord: wordPos(startWord),
	endWord: wordPos(endWord),
});

describe("selectionSpans (LESE-274)", () => {
	it("tints the selected words a highlight does not already tint", () => {
		expect(selectionSpans({ start: 0, end: 4 }, [])).toEqual([{ start: 0, end: 5 }]);
		expect(selectionSpans({ start: 0, end: 4 }, [span(1, 2)])).toEqual([
			{ start: 0, end: 1 },
			{ start: 3, end: 5 },
		]);
		expect(selectionSpans({ start: 1, end: 2 }, [span(0, 3)])).toEqual([]);
	});
});

describe("the selection bar follows its selection (LESE-274)", () => {
	it("closes once a move leaves none of its words on screen, and draws both handles while they are", async () => {
		let rects = [new DOMRect(10, 100, 60, 20)];
		const { view, asMarks, move } = stubView(() => rects);
		const r = await render(bar(asMarks, { id: 1, words: { start: 1, end: 2 }, moving: false }));
		const start = r.container.querySelector<HTMLElement>("[data-testid=selection-handle-start]");
		const end = r.container.querySelector<HTMLElement>("[data-testid=selection-handle-end]");
		expect([start?.style.display, end?.style.display]).toEqual(["block", "block"]);
		expect(view.decorations.set).toHaveBeenCalledWith("selection", [{ start: 1, end: 3 }]);
		move();
		expect(view.input.clearSelection).not.toHaveBeenCalled();
		rects = [new DOMRect(500, 100, 60, 20)];
		move();
		expect(view.input.clearSelection).toHaveBeenCalledOnce();
		r.unmount();
		expect(view.decorations.set).toHaveBeenLastCalledWith("selection", []);
	});

	it("is placed again when its buttons change with the saved highlight (LESE-432.11)", async () => {
		const rects = vi.fn(() => [new DOMRect(330, 100, 60, 20)]);
		const { asMarks } = stubView(rects);
		const selection = { id: 1, words: { start: 1, end: 2 }, moving: false };
		const r = await render(bar(asMarks, selection));
		const button =
			document.querySelector<HTMLElement>('[aria-label="Highlight"]') ??
			[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Highlight");
		const before = rects.mock.calls.length;
		await r.rerender(bar(asMarks, selection));
		expect(rects.mock.calls.length, "an unchanged bar stays").toBe(before);
		db.add.mockImplementation((_row, on) => on?.onSuccess?.());
		await act(async () => button?.click());
		const styled = rects.mock.calls.length;
		expect(styled).toBeGreaterThan(before);
		db.highlights = [{ ...row(1, 2), id: db.add.mock.calls[0][0].id }];
		await r.rerender(bar(asMarks, selection));
		expect(rects.mock.calls.length, "Share came in with the saved row").toBeGreaterThan(styled);
		r.unmount();
	});

	it("lets the word under a moving end be found through its own handles and toolbar", async () => {
		const { asMarks } = stubView(() => [new DOMRect(10, 100, 60, 20)]);
		const r = await render(bar(asMarks, { id: 1, words: { start: 1, end: 2 }, moving: true }));
		const wrapper = () => document.querySelector("[data-selection-bar]") as HTMLElement;
		expect(wrapper().classList).toContain("pointer-events-none");
		await r.rerender(bar(asMarks, { id: 1, words: { start: 1, end: 2 }, moving: false }));
		expect(wrapper().classList, "a resting toolbar takes taps").not.toContain(
			"pointer-events-none",
		);
		r.unmount();
	});

	it("stays while a handle still drags its end off screen", async () => {
		const { view, asMarks, move } = stubView(() => []);
		const r = await render(bar(asMarks, { id: 1, words: { start: 1, end: 2 }, moving: true }));
		move();
		expect(view.input.clearSelection).not.toHaveBeenCalled();
		r.unmount();
	});
});

describe("a handle drag over a saved highlight (LESE-274)", () => {
	it("leaves a highlight alone that a new selection only passed over while it moved", async () => {
		db.highlights = [row(1, 2)];
		const { asMarks } = stubView(() => [new DOMRect(10, 100, 60, 20)]);
		const r = await render(bar(asMarks, { id: 2, words: { start: 1, end: 1 }, moving: true }));
		await r.rerender(bar(asMarks, { id: 2, words: { start: 1, end: 2 }, moving: true }));
		await r.rerender(bar(asMarks, { id: 2, words: { start: 1, end: 3 }, moving: true }));
		await r.rerender(bar(asMarks, { id: 2, words: { start: 1, end: 3 }, moving: false }));
		expect(db.update).not.toHaveBeenCalled();
		r.unmount();
	});

	it("resizes the row once the drag lets go, not while it moves", async () => {
		db.highlights = [row(1, 2)];
		const { asMarks } = stubView(() => [new DOMRect(10, 100, 60, 20)]);
		const r = await render(bar(asMarks, { id: 1, words: { start: 1, end: 2 }, moving: false }));
		await r.rerender(bar(asMarks, { id: 1, words: { start: 1, end: 3 }, moving: true }));
		expect(db.update).not.toHaveBeenCalled();
		await r.rerender(bar(asMarks, { id: 1, words: { start: 1, end: 3 }, moving: false }));
		expect(db.update).toHaveBeenCalledOnce();
		expect(db.update.mock.calls[0][0]).toMatchObject({
			id: "h1",
			data: { startWord: 1, endWord: 3, text: "beta gamma delta" },
		});
		r.unmount();
	});
});

describe("Copy in the selection bar (LESE-286)", () => {
	it("copies the selected words, saves nothing and closes the selection", async () => {
		const { view, asMarks } = stubView(() => [new DOMRect(10, 100, 60, 20)]);
		const r = await render(bar(asMarks, { id: 1, words: { start: 1, end: 2 }, moving: false }));
		const copy = [...document.querySelectorAll("button")].find(
			(b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === "Copy",
		);
		act(() => copy?.click());
		expect(copySelection).toHaveBeenCalledWith("beta gamma");
		expect(db.add).not.toHaveBeenCalled();
		expect(db.update).not.toHaveBeenCalled();
		expect(view.input.clearSelection).toHaveBeenCalledOnce();
		r.unmount();
	});
});

describe("sharing a saved highlight in a buddy read (LESE-118.3)", () => {
	it("offers Buddy read inside the share sheet, not as its own toolbar action", async () => {
		db.highlights = [row(1, 2)];
		const { asMarks } = stubView(() => [new DOMRect(10, 100, 60, 20)]);
		const onShareCard = vi.fn();
		const onShare = vi.fn();
		const r = await render(
			<SelectionBar
				book={book}
				model={model}
				selection={{ id: 1, words: { start: 1, end: 2 }, moving: false }}
				view={asMarks}
				hostRef={host()}
				onAddToGlossary={() => {}}
				dictionary={{ onSearch: () => {} }}
				onShareCard={onShareCard}
				onShare={onShare}
			/>,
		);
		const labels = [...document.querySelectorAll("button")].map((b) =>
			(b.getAttribute("aria-label") ?? b.textContent ?? "").trim(),
		);
		expect(labels).toContain("Share");
		expect(labels).not.toContain("Buddy read");
		const share = [...document.querySelectorAll("button")].find(
			(b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === "Share",
		);
		act(() => share?.click());
		const [highlight, onBuddyRead] = onShareCard.mock.calls[0];
		expect(highlight.id).toBe("h1");
		onBuddyRead();
		expect(onShare).toHaveBeenCalledWith({ highlight, text: "beta gamma" });
		r.unmount();
	});
});
