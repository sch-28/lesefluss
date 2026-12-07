import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { block, markupOf, TextBuilder } from "../../dom/__tests__/fixture";
import { buildBookModel } from "../../model/book-model";
import type { LegacyColumns } from "../../model/legacy-markup";
import { createPageLayout } from "../page-layout";
import { createScrollLayout, type ScrollLayoutOptions } from "../scroll-layout";

const box = (top: number, height: number) =>
	({ left: 0, top, width: 300, height, right: 300, bottom: top + height }) as DOMRect;

/** Lays the blocks out at the given tops; words in visually hidden markers get no box. */
function stubLayout(tops: Record<string, number>) {
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
		if (this.classList.contains("lf-scroll")) return box(0, 600);
		const title = this.classList.contains("lf-chapter-title") && tops[`title ${this.textContent}`];
		if (typeof title === "number") return box(title, 40);
		// The first chapter ends with the figure, cut by the top edge; the next starts right below.
		const section = (this as HTMLElement).dataset.section;
		if (section === "0") return box(-400, 420);
		if (section === "1") return box(20, 800);
		return box(-400, 1200);
	});
	vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
		const el = this.startContainer.parentElement;
		if (!el || el.closest(".lf-alt-hidden")) return [] as unknown as DOMRectList;
		const line = el.closest("p, h1, h2, h3");
		const top = line ? tops[line.textContent ?? ""] : undefined;
		return (top === undefined ? [] : [box(top, 20)]) as unknown as DOMRectList;
	});
}

function scrollLayoutOver(
	text: string,
	markup: object | null,
	tops: Record<string, number>,
	legacy?: LegacyColumns,
	options?: ScrollLayoutOptions,
) {
	const json = markup && serializeBookMarkup(markupOf(markup));
	const model = buildBookModel(text, json, WordIndex.build(text), legacy);
	const layout = createScrollLayout(new BookRenderer(model, {}), options);
	const host = document.createElement("div");
	document.body.append(host);
	layout.render(host);
	stubLayout(tops);
	const viewport = host.querySelector(".lf-scroll") as HTMLElement;
	Object.defineProperty(viewport, "clientHeight", { value: 600 });
	layout.goToWord({ word: 0, offsetPx: 0 });
	return { layout, index: WordIndex.build(text) };
}

const wordAt = (index: WordIndex, char: number) => {
	let w = 0;
	while (w + 1 < index.wordCount && index.charOf(w + 1) <= char) w++;
	return w;
};

describe("the word a layout samples below content that has no words", () => {
	let destroy = () => {};
	afterEach(() => {
		destroy();
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});

	it("C3r: a figure cut by the top edge above a `# ` heading: the anchor is the heading's first rendered word", () => {
		const t = new TextBuilder();
		const before = t.add("one two three");
		t.add("\n\n");
		const figureAt = t.add("").start;
		const nextChapter = t.add("\n\n").end;
		t.add("# ");
		const heading = t.add("Two");
		t.add("\n\n");
		const after = t.add("four five six");
		const { layout, index } = scrollLayoutOver(
			t.text,
			{
				blocks: [
					block("paragraph", before),
					block("figure", { start: figureAt, end: figureAt }, { width: 300, height: 400 }),
					block("heading", heading, { level: 1 }),
					block("paragraph", after),
				],
				headings: [{ ...heading, level: 1 }],
				chapters: [
					{ title: "One", start: textOffset(0) },
					{ title: "Two", start: nextChapter },
				],
				imageAnchors: [{ at: textOffset(figureAt), image: "map", alt: "" }],
			},
			{ "one two three": -320, Two: 30, "four five six": 70 },
		);
		destroy = () => layout.destroy();

		const headingWord = wordAt(index, heading.start);
		expect(index.charOf(headingWord)).toBe(heading.start);
		expect(document.querySelectorAll(".lf-section")).toHaveLength(2);
		expect(layout.sample()).toEqual({ word: headingWord, offsetPx: 30 });
	});

	it("C2: a chapter title the renderer injects at the top edge: the anchor is the chapter's first word below it", () => {
		const text = "one two three\n\nfour five six";
		const { layout } = scrollLayoutOver(
			text,
			null,
			{ "one two three": -320, "four five six": 40 },
			{
				chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
				links: [],
				images: [],
			},
		);
		destroy = () => layout.destroy();

		const title = document.querySelector('[data-section="1"] .lf-chapter-title');
		expect(title?.textContent).toBe("Two");
		expect(layout.sample()).toEqual({ word: 3, offsetPx: 40 });
	});

	it("C2: a jump to the first word under an injected chapter title shows the title at the view top, as the heading item", () => {
		const text = "one two three\n\nfour five six";
		const { layout } = scrollLayoutOver(
			text,
			null,
			{ "one two three": -320, "title Two": 0, "four five six": 40 },
			{
				chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
				links: [],
				images: [],
			},
		);
		destroy = () => layout.destroy();
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		Object.defineProperty(viewport, "scrollHeight", { value: 5000 });

		expect(
			layout.goToWord({ word: 3, offsetPx: 0, opening: true }),
			"the title is at the top already",
		).toBeNull();
		expect(
			layout.goToWord({ word: 3, offsetPx: 40 }),
			"a sampled offset keeps the word's line",
		).toBeNull();
		expect(
			layout.goToWord({ word: 4, offsetPx: 0 }),
			"a later word aims at its own line",
		).not.toBeNull();
	});

	it("I6d: under chrome over the view's top a jump lands its heading or line the inset below it; a seek that is no jump ignores the inset", () => {
		const text = "one two three\n\nfour five six";
		let inset = 24;
		const { layout } = scrollLayoutOver(
			text,
			null,
			{ "one two three": -320, "title Two": 0, "four five six": 40 },
			{
				chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
				links: [],
				images: [],
			},
			{ jumpInsetPx: () => inset },
		);
		destroy = () => layout.destroy();
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		Object.defineProperty(viewport, "scrollHeight", { value: 5000 });
		const from1000 = (kept: Parameters<typeof layout.goToWord>[0]) => {
			viewport.scrollTop = 1000;
			return layout.goToWord(kept);
		};

		expect(from1000({ word: 3, offsetPx: 0, opening: true }), "the title").toBe(976);
		expect(from1000({ word: 4, offsetPx: 0, opening: true }), "a word's own line").toBe(1016);
		expect(from1000({ word: 4, offsetPx: 0 }), "a sampled or Back seek").toBe(1040);
		expect(from1000({ word: 4, offsetPx: 40 }), "a kept offset").toBeNull();
		inset = 0;
		expect(from1000({ word: 3, offsetPx: 0, opening: true }), "no chrome: at the top").toBeNull();
		expect(layout.sample(), "the word at rest is found as before").toEqual({
			word: 3,
			offsetPx: 40,
		});
	});

	it("C11: an offset kept for a taller view than this one would hide the word: the word goes to the top", () => {
		const text = "one two three\n\nfour five six";
		const { layout } = scrollLayoutOver(text, null, { "one two three": -320, "four five six": 40 });
		destroy = () => layout.destroy();
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		Object.defineProperty(viewport, "scrollHeight", { value: 5000 });
		viewport.scrollTop = 1000;
		expect(layout.goToWord({ word: 4, offsetPx: 900 }), "the word's line at the top").toBe(1040);
		viewport.scrollTop = 1000;
		expect(
			layout.goToWord({ word: 4, offsetPx: 40 }),
			"an offset inside the view is kept",
		).toBeNull();
	});

	it("I6d: the words under chrome over the view's top are not on screen", () => {
		const text = "one two three\n\nfour five six";
		let inset = 24;
		const { layout } = scrollLayoutOver(
			text,
			null,
			{ "one two three": 0, "title Two": 20, "four five six": 40 },
			{
				chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
				links: [],
				images: [],
			},
			{ jumpInsetPx: () => inset },
		);
		destroy = () => layout.destroy();
		expect(layout.visibleWords()?.start, "under the strip").toBe(3);
		inset = 0;
		expect(layout.visibleWords()?.start, "no chrome").toBe(0);
		expect(layout.sample()?.word, "the sample ignores the strip").toBe(0);
	});

	it("I6d: a jump re-aimed after the strip left (Read here, then a relayout) keeps the inset it landed with", () => {
		const text = "one two three\n\nfour five six";
		let inset = 24;
		const { layout } = scrollLayoutOver(
			text,
			null,
			{ "one two three": -320, "title Two": 0, "four five six": 40 },
			{
				chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
				links: [],
				images: [],
			},
			{ jumpInsetPx: () => inset },
		);
		destroy = () => layout.destroy();
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		Object.defineProperty(viewport, "scrollHeight", { value: 5000 });
		const jump = { word: 3, offsetPx: 0, opening: true as const };
		viewport.scrollTop = 1000;
		expect(layout.goToWord(jump), "the jump lands below the strip").toBe(976);
		inset = 0;
		viewport.scrollTop = 1000;
		expect(layout.goToWord(jump), "the same jump's re-aim").toBe(976);
		viewport.scrollTop = 1000;
		expect(layout.goToWord({ ...jump }), "a new jump reads the inset again").toBeNull();
	});

	it("I6d: a jump re-aimed by the layout of a reopen into the held session keeps the inset it landed with", () => {
		const text = "one two three\n\nfour five six";
		const tops = { "one two three": -320, "title Two": 0, "four five six": 40 };
		const legacy = {
			chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
			links: [],
			images: [],
		};
		let inset = 24;
		const jump = { word: 3, offsetPx: 0, opening: true as const };
		const aimIn = (layout: ReturnType<typeof scrollLayoutOver>["layout"]) => {
			const viewport = document.querySelector(".lf-scroll") as HTMLElement;
			Object.defineProperty(viewport, "scrollHeight", { value: 5000 });
			viewport.scrollTop = 1000;
			return layout.goToWord(jump);
		};
		const first = scrollLayoutOver(text, null, tops, legacy, { jumpInsetPx: () => inset });
		expect(aimIn(first.layout), "the jump lands below the strip").toBe(976);
		first.layout.destroy();
		document.body.replaceChildren();
		vi.restoreAllMocks();

		inset = 0;
		const reopened = scrollLayoutOver(text, null, tops, legacy, { jumpInsetPx: () => inset });
		destroy = () => reopened.layout.destroy();
		expect(aimIn(reopened.layout), "the held jump's re-aim after the reopen").toBe(976);
	});

	it("I6d: a jump to a chapter that opens on a title image, mounted alone at the flow's top, mounts the chapter before so the image can land below the strip", () => {
		const t = new TextBuilder();
		const first = t.add("one two three");
		t.add("\n\n");
		const second = t.add("four five six");
		t.add("\n\n");
		const figureAt = t.add("").start;
		t.add("\n\n");
		const opening = t.add("seven eight");
		const markup = {
			blocks: [
				block("paragraph", first),
				block("paragraph", second),
				block("figure", { start: figureAt, end: figureAt }, { width: 300, height: 400 }),
				block("paragraph", opening),
			],
			chapters: [
				{ title: "One", start: textOffset(0) },
				{ title: "Two", start: textOffset(second.start) },
				{ title: "Three", start: textOffset(figureAt) },
			],
			imageAnchors: [{ at: textOffset(figureAt), image: "title", alt: "" }],
		};
		const jumpWith = (inset: number) => {
			const { layout, index } = scrollLayoutOver(t.text, markup, {}, undefined, {
				jumpInsetPx: () => inset,
			});
			// The chapter mounted alone: its title image on the flow's top padding, its first line below the image.
			vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
				this: Element,
			) {
				if (this.classList.contains("lf-scroll")) return box(0, 600);
				if (this.tagName === "FIGURE") return box(24, 400);
				return box(0, 1200);
			});
			vi.spyOn(Range.prototype, "getClientRects").mockImplementation(
				() => [box(424, 20)] as unknown as DOMRectList,
			);
			layout.goToWord({ word: wordAt(index, opening.start), offsetPx: 0, opening: true });
			const mounted = layout.mountedSections();
			layout.destroy();
			vi.restoreAllMocks();
			document.body.replaceChildren();
			return mounted;
		};

		expect(jumpWith(48), "under the strip: the chapter before is mounted above").toEqual([1, 2]);
		expect(jumpWith(0), "no strip: the image already fits under the top").toEqual([2]);
	});

	it("C2: a Contents jump to a chapter that opens on a title image shows the image at the view top, not its first line", () => {
		const t = new TextBuilder();
		const before = t.add("one two three");
		t.add("\n\n");
		const figureAt = t.add("").start;
		t.add("\n\n");
		const after = t.add("four five six");
		t.add("\n\n");
		const more = t.add("seven eight");
		const { layout, index } = scrollLayoutOver(
			t.text,
			{
				blocks: [
					block("paragraph", before),
					block("figure", { start: figureAt, end: figureAt }, { width: 300, height: 400 }),
					block("paragraph", after),
					block("paragraph", more),
				],
				chapters: [
					{ title: "One", start: textOffset(0) },
					{ title: "Two", start: textOffset(figureAt) },
				],
				imageAnchors: [{ at: textOffset(figureAt), image: "title", alt: "" }],
			},
			{ "one two three": -900, "four five six": 0, "seven eight": 40 },
		);
		destroy = () => layout.destroy();
		const chapterWord = wordAt(index, after.start);
		layout.goToWord({ word: chapterWord, offsetPx: 0, opening: true });
		const figure = document.querySelector('[data-section="1"] figure') as HTMLElement;
		expect(figure, "the title image opens the chapter's section").not.toBeNull();
		const rect = Element.prototype.getBoundingClientRect as unknown as {
			getMockImplementation(): (this: Element) => DOMRect;
		};
		const lay = rect.getMockImplementation();
		const marker = document.createElement("span");
		marker.className = "lf-alt-hidden";
		figure.before(marker);
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
			this: Element,
		) {
			if (this === marker) return box(-2000, 1);
			return this === figure ? box(-420, 420) : lay.call(this);
		});
		const viewport = document.querySelector(".lf-scroll") as HTMLElement;
		Object.defineProperty(viewport, "scrollHeight", { value: 5000 });
		viewport.scrollTop = 1000;

		expect(
			layout.goToWord({ word: chapterWord, offsetPx: 0, opening: true }),
			"a hidden marker before the image is not the opening",
		).toBe(580);
		viewport.scrollTop = 1000;
		expect(
			layout.goToWord({ word: chapterWord, offsetPx: 0 }),
			"read-aloud reaching the chapter keeps the spoken word's line at the top, no scroll up to the image",
		).toBeNull();
		viewport.scrollTop = 1000;
		expect(
			layout.goToWord({ word: wordAt(index, more.start), offsetPx: 0 }),
			"a word inside the chapter aims at its own line",
		).toBe(1040);
	});

	it("C2: a chapter title the renderer injects on the page: the page's anchor is the chapter's first word below it", () => {
		const text = "one two three\n\nfour five six";
		const legacy: LegacyColumns = {
			chapters: [{ title: "Two", startWord: 3 }] as LegacyColumns["chapters"],
			links: [],
			images: [],
		};
		const model = buildBookModel(text, null, WordIndex.build(text), legacy);
		const layout = createPageLayout(new BookRenderer(model, {}), {
			animate: false,
			yieldToBrowser: async () => {},
		});
		destroy = () => layout.destroy();
		const host = document.createElement("div");
		Object.defineProperty(host, "clientWidth", { value: 400 });
		document.body.append(host);
		layout.render(host);
		stubLayout({ "one two three": 0, "four five six": 40 });
		layout.goToWord({ word: 4, offsetPx: 0 });

		expect(document.querySelector(".lf-pages .lf-chapter-title")?.textContent).toBe("Two");
		expect(layout.sample()).toEqual({ word: 3, offsetPx: 0 });
	});
});
