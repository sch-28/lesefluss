import { BOOK_FORMAT_VERSION, type BookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import type { SaveSource } from "../../../test-hooks/reader";
import { BookRenderer } from "../../book-renderer";
import {
	createDecorations,
	type DecorationGroup,
	HIGHLIGHT_GROUPS,
} from "../../decorations/decorations";
import { attachInput } from "../../input/attach-input";
import type { WordSelection } from "../../input/selection";
import { buildBookModel } from "../../model/book-model";
import { createPositionController } from "../../position/controller";
import type { SaveWriter } from "../../position/save-writer";
import { positionViewOf } from "../layout";
import { createPageLayout, type PageLayout } from "../page-layout";
import { createScrollLayout, type ScrollLayout } from "../scroll-layout";
import "../../dom/reader.css";

/**
 * Dev-only page for the layout specs. Every word of the synthetic book is
 * `w<index>`, so a spec reads the expected word off the screen without the
 * code under test.
 */
const params = new URLSearchParams(location.search);
const num = (key: string, fallback: number) => Number(params.get(key) ?? fallback);
const mode = params.get("mode") === "page" ? "page" : "scroll";
const sections = num("sections", 60);
const wordsPerSection = num("words", 3000);
const start = num("start", 0);
/** A level-3 heading after about every this many words; 0 for none. */
const subheads = num("subheads", 0);

function syntheticBook() {
	const pieces: string[] = [];
	const blocks: BookMarkup["blocks"] = [];
	const headings: BookMarkup["headings"] = [];
	const chapters: BookMarkup["chapters"] = [];
	let at = 0;
	let word = 0;
	const add = (count: number) => {
		const piece = Array.from({ length: count }, () => `w${word++}`).join(" ");
		const range = { start: textOffset(at), end: textOffset(at + piece.length) };
		pieces.push(piece);
		at += piece.length + 2;
		blocks.push({ kind: "paragraph", ...range });
		return range;
	};
	for (let s = 0; s < sections; s++) {
		const heading = add(2);
		chapters.push({ title: `Chapter ${s + 1}`, start: heading.start });
		headings.push({ ...heading, level: 2 });
		const end = word + wordsPerSection;
		let nextSubhead = word + subheads;
		for (let p = 0; word < end; p++) {
			if (subheads > 0 && word >= nextSubhead && end - word > 200) {
				headings.push({ ...add(3), level: 3 });
				nextSubhead = word + subheads + ((p * 53) % subheads);
			}
			add(Math.min(end - word, 30 + ((p * 37) % 140)));
		}
	}
	const text = pieces.join("\n\n");
	const markup = {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks,
		marks: [],
		headings,
		chapters,
		imageAnchors: [],
		pageBreaks: [],
	} as BookMarkup;
	return { text, markup: JSON.stringify(markup) };
}

const { text, markup } = syntheticBook();
const model = buildBookModel(text, markup, WordIndex.build(text));
const renderer = new BookRenderer(model);
const saves: { word: number; source: SaveSource }[] = [];
const writer: SaveWriter = {
	save: (word, source) => saves.push({ word, source }),
	flush: async () => true,
	adopt() {},
	dispose: async () => {},
};
/** A spec moves this clock forward to read at a reading pace without waiting. */
let skipped = 0;
const clock = {
	advance(ms: number) {
		skipped += ms;
	},
};
const controller = createPositionController({
	word: start,
	wordCount: model.wordChars.length,
	writer,
	now: () => Date.now() + skipped,
});
const host = document.getElementById("host") as HTMLElement;
host.style.fontSize = `${num("font", 18)}px`;
const layout: ScrollLayout | PageLayout =
	mode === "page"
		? createPageLayout(renderer, {
				margin: 16,
				animate: params.get("anim") !== "0",
				chunkWords: params.has("chunk") ? num("chunk", 2000) : undefined,
			})
		: createScrollLayout(renderer, { maxMounted: num("cap", 8) });
layout.render(host);
layout.onUserNavigate(controller);
controller.attach(positionViewOf(layout));

/** Per section: highlights, search hits and glossary names, as a heavily marked-up chapter has them. */
function decorate() {
	const decorations = createDecorations();
	const spans = new Map<Exclude<DecorationGroup, "active">, { start: number; end: number }[]>();
	const add = (group: Exclude<DecorationGroup, "active">, start: number, length: number) => {
		const list = spans.get(group) ?? [];
		list.push({ start, end: start + length });
		spans.set(group, list);
	};
	const per = (count: number) => Math.max(1, Math.floor(wordsPerSection / count));
	for (const section of model.sections) {
		const first = section.startWord + 2;
		for (let i = 0; i < 500; i++) {
			add(`highlight-${HIGHLIGHT_GROUPS[i % 4]}`, first + i * per(500), 1 + (i % 3));
		}
		for (let i = 0; i < 100; i++) add("search", first + 1 + i * per(100), 1);
		for (let i = 0; i < 200; i++) add("glossary", first + 3 + i * per(200), 1);
	}
	for (const [group, list] of spans) decorations.set(group, list);
	layout.onSectionsChange(decorations.sync);
	return decorations;
}
const decorations = params.has("decorate") ? decorate() : null;

const selections: (WordSelection | null)[] = [];
if (params.has("input")) {
	attachInput(host, layout, {
		twoFingerTap: () => {},
		selection: (words) => selections.push(words),
		edgeTurn: mode === "page" ? (direction) => (layout as PageLayout).turn(direction) : undefined,
	});
}

Object.assign(window, {
	harness: {
		mode,
		layout,
		controller,
		clock,
		saves,
		model,
		sections: model.sections.length,
		decorations,
		selections,
	},
});
document.body.dataset.ready = "1";
