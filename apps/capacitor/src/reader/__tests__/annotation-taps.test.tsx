import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GlossaryRange } from "@/pages/reader/use-glossary-decorations";
import type { Book, GlossaryEntry, Highlight } from "@/services/db/schema";
import { click, render } from "../../test/render";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";
import { mountedLine } from "../input/__tests__/input-fixture";
import { sectionsEmitter } from "../layouts/layout";
import { createOverlays } from "../overlays/overlays";
import { SelectionBar } from "../shell/selection-bar";
import type { MarksView } from "../shell/selection-marks";
import { type AnnotationTap, useAnnotationTaps } from "../shell/use-annotation-taps";
import type { LayoutView } from "../shell/use-layout-view";

let highlights: Highlight[] = [];
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useHighlights: () => ({ data: highlights }),
		useAddHighlight: () => ({ mutate: vi.fn() }),
		useUpdateHighlight: () => ({ mutate: vi.fn() }),
		useDeleteHighlight: () => ({ mutate: vi.fn() }),
		useAddGlossaryEntry: () => ({ mutate: vi.fn() }),
		useUpdateGlossaryEntry: () => ({ mutate: vi.fn() }),
		useDeleteGlossaryEntry: () => ({ mutate: vi.fn() }),
	},
}));

vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));
vi.mock("@/services/dictionary/client", () => ({ lookupWord: async () => ({ entry: null }) }));
vi.mock("@/services/wikipedia/client", async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchWikipediaSummary: async () => ({ kind: "none" }),
}));

afterEach(() => {
	highlights = [];
	vi.restoreAllMocks();
});

const kel = { id: "kel", label: "Kelsier" } as GlossaryEntry;
const yellow = { id: "h", startWord: 2, endWord: 4, color: "yellow" } as Highlight;
const data = {
	highlights: [yellow],
	glossary: [kel],
	glossaryRanges: new Map([[0, [{ entryId: "kel", startWord: 8, endWord: 8 } as GlossaryRange]]]),
	paragraphs: [],
	paragraphOffsets: [],
};

async function mountTaps(selectable = true) {
	const select = vi.fn(() => selectable);
	const view = { input: { select } } as unknown as LayoutView;
	const out: { current: ReturnType<typeof useAnnotationTaps> | null } = { current: null };
	function Probe() {
		out.current = useAnnotationTaps(
			view,
			data,
			{ id: "b", wordIndex: null as never },
			{ current: () => null },
		);
		return null;
	}
	await render(<Probe />);
	const tap = (t: AnnotationTap) => {
		let opened = false;
		act(() => {
			opened = out.current?.tap(t) ?? false;
		});
		return opened;
	};
	return { tap, select, entry: () => out.current?.glossary.editor.entry ?? null };
}

describe("annotation taps", () => {
	it("a tap inside a highlight selects all of it, so the bar offers its colour, note and delete", async () => {
		const { tap, select, entry } = await mountTaps();
		expect(tap({ word: 3, badge: null, discussion: null })).toBe(true);
		expect(select).toHaveBeenCalledWith({ start: 2, end: 4 });
		expect(entry()).toBeNull();
	});

	it("a highlight that can't be selected (not all mounted) leaves the tap to the layout", async () => {
		const { tap, select } = await mountTaps(false);
		expect(tap({ word: 3, badge: null, discussion: null })).toBe(false);
		expect(select).toHaveBeenCalled();
	});

	it("a tap on a glossary term or its badge opens the entry", async () => {
		const { tap, select, entry } = await mountTaps();
		expect(tap({ word: 8, badge: null, discussion: null })).toBe(true);
		expect(entry()?.id).toBe("kel");
		expect(tap({ word: 3, badge: 8, discussion: null })).toBe(true);
		expect(select).not.toHaveBeenCalled();
	});

	it("a tap on plain text or off the text opens nothing and is left to the layout", async () => {
		const { tap, select, entry } = await mountTaps();
		expect(tap({ word: 6, badge: null, discussion: null })).toBe(false);
		expect(tap({ word: null, badge: null, discussion: null })).toBe(false);
		expect(select).not.toHaveBeenCalled();
		expect(entry()).toBeNull();
	});
});

describe("glossary badges", () => {
	it("finds the badge drawn under a point, though the layer lets taps through", () => {
		const { section } = mountedLine();
		const root = section.el.parentElement as HTMLElement;
		const overlays = createOverlays(root, {
			onSectionsChange: sectionsEmitter(() => [section]).subscribe,
			relayout: () => {},
		});
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
			this: HTMLElement,
		) {
			if (!this.classList.contains("lf-badge")) return new DOMRect(0, 0, 0, 0);
			return new DOMRect(Number.parseFloat(this.style.left), 0, 12, 12);
		});
		overlays.setBadges([{ word: 2, color: "#f00", initial: "G" }]);
		expect(overlays.badgeAt(115, 6)).toBe(2);
		expect(overlays.badgeAt(60, 6)).toBeNull();
		overlays.dispose();
	});
});

const barView = (onDone: () => void) =>
	({
		input: { clearSelection: onDone, grab: () => {} },
		rectsFor: () => [],
		decorations: { set: () => {} },
		onMoved: () => () => {},
	}) as unknown as MarksView;

describe("the selection bar's glossary action", () => {
	it("hands the selected text to the glossary and ends the selection", async () => {
		const text = "alpha beta gamma delta";
		const model = modelOf(
			text,
			markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
		);
		const onAddToGlossary = vi.fn();
		const onDone = vi.fn();
		const r = await render(
			<SelectionBar
				book={{ id: "b", language: "en" } as Book}
				model={model}
				selection={{ id: 1, words: { start: 1, end: 2 }, moving: false }}
				view={barView(onDone)}
				hostRef={{ current: null }}
				onAddToGlossary={onAddToGlossary}
				dictionary={{ onSearch: () => {} }}
			/>,
		);
		await click(r.getButton("Glossary"));
		expect(onAddToGlossary).toHaveBeenCalledWith("beta gamma");
		expect(onDone).toHaveBeenCalled();
		r.unmount();
	});

	it("offers the looked-up word to the glossary from the dictionary", async () => {
		const text = "alpha beta gamma delta";
		const model = modelOf(
			text,
			markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
		);
		const onAddToGlossary = vi.fn();
		const onDone = vi.fn();
		const r = await render(
			<SelectionBar
				book={{ id: "b", language: "en" } as Book}
				model={model}
				selection={{ id: 1, words: { start: 1, end: 1 }, moving: false }}
				view={barView(onDone)}
				hostRef={{ current: null }}
				onAddToGlossary={onAddToGlossary}
				dictionary={{ onSearch: () => {} }}
			/>,
		);
		await click(r.getButton("Look up"));
		await click(r.getButton("Add to glossary"));
		expect(onAddToGlossary).toHaveBeenCalledWith("beta");
		expect(onDone).toHaveBeenCalled();
		r.unmount();
	});

	it("offers search in book from the looked-up word, as the word-tap dictionary does (LESE-302.1)", async () => {
		const text = "alpha beta gamma delta";
		const model = modelOf(
			text,
			markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
		);
		const onSearch = vi.fn();
		const onDone = vi.fn();
		const r = await render(
			<SelectionBar
				book={{ id: "b", language: "en" } as Book}
				model={model}
				selection={{ id: 1, words: { start: 2, end: 2 }, moving: false }}
				view={barView(onDone)}
				hostRef={{ current: null }}
				onAddToGlossary={() => {}}
				dictionary={{ onSearch }}
			/>,
		);
		await click(r.getButton("Look up"));
		await click(r.getButton("Search in book"));
		expect(onSearch).toHaveBeenCalledWith("gamma");
		expect(onDone).toHaveBeenCalled();
		r.unmount();
	});

	it("looks a phrase up whole, without the punctuation around it (LESE-292)", async () => {
		const text = "alpha beta gamma, delta";
		const model = modelOf(
			text,
			markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
		);
		const onSearch = vi.fn();
		const r = await render(
			<SelectionBar
				book={{ id: "b", language: "en" } as Book}
				model={model}
				selection={{ id: 1, words: { start: 1, end: 2 }, moving: false }}
				view={barView(() => {})}
				hostRef={{ current: null }}
				onAddToGlossary={() => {}}
				dictionary={{ onSearch }}
			/>,
		);
		await click(r.getButton("Look up"));
		await click(r.getButton("Search in book"));
		expect(onSearch).toHaveBeenCalledWith("beta gamma");
		r.unmount();
	});
});
