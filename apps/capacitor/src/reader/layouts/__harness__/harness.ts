import {
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	type ReaderColumns,
	type ReaderTextWidth,
	textOffset,
	WordIndex,
} from "@lesefluss/core";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "../../../components/toast";
import type { SaveSource } from "../../../test-hooks/reader";
import { BookRenderer } from "../../book-renderer";
import {
	createDecorations,
	type DecorationGroup,
	HIGHLIGHT_GROUPS,
} from "../../decorations/decorations";
import { applyTypography, type Typography } from "../../dom/typography";
import { attachInput } from "../../input/attach-input";
import type { WordSelection } from "../../input/selection";
import { buildBookModel } from "../../model/book-model";
import type { LegacyColumns } from "../../model/legacy-markup";
import { createOverlays } from "../../overlays/overlays";
import { createPositionController } from "../../position/controller";
import { type SaveWriter, scheduleTimeout } from "../../position/save-writer";
import { chaptersOf } from "../../shell/book-outline";
import { deferredWhileBusy } from "../../shell/device-deferral";
import { createExternalFollow } from "../../shell/external-follow";
import { createVoiceBridge } from "../../shell/playback-bridges";
import { createReaderApi } from "../../shell/reader-api";
import { createRsvpBridge } from "../../shell/rsvp-bridge";
import { searchHits } from "../../shell/search-hits";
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
/** Every third paragraph carries the book's own right alignment, for Book formatting. */
const hints = params.has("hints");
/** Every block right to left, as an Arabic or Hebrew book marks its blocks. */
const dir = params.has("rtl") ? ("rtl" as const) : undefined;
/** Every paragraph this many words long; 0 for the mixed lengths. */
const paragraphWords = num("para", 0);
/** A cover image this tall above word 0, as an EPUB's cover and title page sit above its first text. */
const coverPx = num("cover", 0);
/** A figure this tall before every chapter heading; 0 for none. */
const figurePx = num("figure", 0);
/** This many images inside every section, each decoded from a data URL as a stored image loads. */
const imagesPerSection = num("images", 0);
/** `declared`: each image's stored size is its real one; `wrong`: a 3:2 box for a square image. */
const imageFit = params.get("imagefit") ?? "declared";
/** An inline mark (emphasis, bold, a link, in turn) on about every this many words; 0 for none. */
const marksEvery = num("marks", 0);
/** Paragraphs carry hyphenated words (`w5-x`, one word) and em dashes (`w8—w10`, the dash is word 9). */
const splits = params.has("splits");
/**
 * Chapters as an old import stored them, without markup: no heading line in the text, so the
 * renderer adds each title above the chapter's first paragraph (`lf-chapter-title`, §17 C2).
 */
const addedTitles = params.has("titles");

/** `count` words from `w<first>` on; a split keeps every label equal to its word index. */
function wordsFrom(first: number, count: number, isSplit: boolean) {
	const parts: string[] = [];
	for (let i = 0, w = first; i < count; i++, w++) {
		if (isSplit && i % 11 === 5) parts.push(`w${w}-x`);
		else if (isSplit && i % 11 === 8 && i + 2 < count) {
			parts.push(`w${w}—w${w + 2}`);
			i += 2;
			w += 2;
		} else parts.push(`w${w}`);
	}
	return parts.join(" ");
}

function syntheticBook() {
	const pieces: string[] = [];
	const blocks: BookMarkup["blocks"] = [];
	const headings: BookMarkup["headings"] = [];
	const chapters: BookMarkup["chapters"] = [];
	const legacyChapters: LegacyColumns["chapters"][number][] = [];
	const figures: BookMarkup["imageAnchors"] = [];
	const marks: BookMarkup["marks"] = [];
	let at = 0;
	let word = 0;
	const add = (count: number, isParagraph = false) => {
		const piece = wordsFrom(word, count, splits && isParagraph);
		word += count;
		const range = { start: textOffset(at), end: textOffset(at + piece.length) };
		if (marksEvery > 0 && isParagraph) markWords(piece, at);
		pieces.push(piece);
		at += piece.length + 2;
		const align = hints && blocks.length % 3 === 1 ? ("right" as const) : undefined;
		blocks.push({ kind: "paragraph", ...range, align, dir });
		return range;
	};
	const markWords = (piece: string, from: number) => {
		let k = 0;
		for (const word of piece.matchAll(/\S+/g)) {
			if (k++ % marksEvery !== 0) continue;
			const range = {
				start: textOffset(from + word.index),
				end: textOffset(from + word.index + word[0].length),
			};
			const kind = marks.length % 3;
			marks.push(
				kind === 0
					? { ...range, type: "em" }
					: kind === 1
						? { ...range, type: "strong" }
						: { ...range, type: "link", href: "https://example.org/" },
			);
		}
	};
	for (let s = 0; s < sections; s++) {
		// In the gap before the heading, as an EPUB's chapter-opening figure sits.
		if (figurePx > 0 && s > 0) figures.push({ at: textOffset(at - 1), image: "figure", alt: "" });
		if (addedTitles) legacyChapters.push({ title: `Chapter ${s + 1}`, startWord: word });
		else {
			const heading = add(2);
			chapters.push({ title: `Chapter ${s + 1}`, start: heading.start });
			headings.push({ ...heading, level: 2 });
		}
		const end = word + wordsPerSection;
		let nextSubhead = word + subheads;
		const imageEvery = imagesPerSection > 0 ? Math.floor(wordsPerSection / imagesPerSection) : 0;
		let nextImage = word + imageEvery;
		for (let p = 0; word < end; p++) {
			if (imageEvery > 0 && word >= nextImage) {
				figures.push({ at: textOffset(at - 1), image: `inline-${figures.length}`, alt: "" });
				nextImage += imageEvery;
			}
			if (subheads > 0 && word >= nextSubhead && end - word > 200) {
				headings.push({ ...add(3), level: 3 });
				nextSubhead = word + subheads + ((p * 53) % subheads);
			}
			add(Math.min(end - word, paragraphWords || 30 + ((p * 37) % 140)), true);
		}
	}
	const text = pieces.join("\n\n");
	const markup = {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks,
		marks,
		headings,
		chapters,
		imageAnchors: [
			...(coverPx > 0 ? [{ at: textOffset(0), image: "cover", alt: "Cover" }] : []),
			...figures,
		],
		pageBreaks: [],
	} as BookMarkup;
	if (addedTitles) {
		const legacy: LegacyColumns = { chapters: legacyChapters, links: [], images: [] };
		return { text, markup: null, legacy };
	}
	return { text, markup: JSON.stringify(markup), legacy: undefined };
}

const { text, markup, legacy } = syntheticBook();
const openStart = performance.now();
const model = buildBookModel(text, markup, WordIndex.build(text), legacy);
/** A 200×200 PNG, so a decode has real pixels to lay out. */
function squarePng(): string {
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 200;
	return canvas.toDataURL("image/png");
}
const inlineImage = imagesPerSection > 0 ? squarePng() : "";
const renderer = new BookRenderer(model, {
	imageSize: (image) =>
		image.startsWith("inline-")
			? { width: 200, height: imageFit === "wrong" ? 133 : 200 }
			: { width: 300, height: image === "figure" ? figurePx : coverPx },
	loadImage: imagesPerSection > 0 ? async () => inlineImage : undefined,
});
const saves: { word: number; source: SaveSource }[] = [];
const writer: SaveWriter = {
	save: (word, source) => saves.push({ word, source }),
	flush: async () => true,
	adopt() {},
	skipped() {},
	lowered: () => false,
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
	schedule: scheduleTimeout,
});
const host = document.getElementById("host") as HTMLElement;
/** The stylesheet's own defaults, so a spec that never sets typography lays out as before. */
let typography: Typography = {
	fontFamily: undefined,
	fontSizePx: num("font", 18),
	lineHeight: 1.6,
	isBold: false,
	letterSpacing: 0,
	wordSpacing: 0,
	paragraphSpacing: 0.9,
	isJustified: false,
	hyphenation: null,
	columnPx: 640,
	marginPx: 16,
	lang: "en",
	formatting: "full",
};
applyTypography(host, typography);
const layout: ScrollLayout | PageLayout =
	mode === "page"
		? createPageLayout(renderer, {
				margin: 16,
				animate: params.get("anim") !== "0",
				chunkWords: params.has("chunk") ? num("chunk", 2000) : undefined,
				columns: {
					columns: (params.get("columns") as ReaderColumns | null) ?? undefined,
					textWidth: (params.get("textwidth") as ReaderTextWidth | null) ?? undefined,
				},
			})
		: createScrollLayout(renderer, {
				maxMounted: num("cap", 8),
				// `inset`: the px the reader's browse strip covers, so a jump while browsing lands below it.
				jumpInsetPx: () => (controller.browseAnchor() ? num("inset", 0) : 0),
			});
layout.render(host);
/** How often the layout asked the controller to re-show the kept word. */
const relayouts = { count: 0 };
layout.onUserNavigate({
	...controller,
	relayout() {
		relayouts.count++;
		controller.relayout();
	},
});
const detach = controller.attach(positionViewOf(layout));
/** Ms from the stored text to the second frame of the first render, the renderer's open time. */
const opened = new Promise<number>((resolve) =>
	requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - openStart))),
);
/** The reader interface search, the contents and the scrub bar jump through. */
const api = createReaderApi(layout, controller, mode);

/** Per section: highlights, search hits and glossary names, as a heavily marked-up chapter has them; `decorate=0` starts with none. */
function decorate(isMarkedUp: boolean) {
	const decorations = createDecorations();
	const spans = new Map<Exclude<DecorationGroup, "active">, { start: number; end: number }[]>();
	const add = (group: Exclude<DecorationGroup, "active">, start: number, length: number) => {
		const list = spans.get(group) ?? [];
		list.push({ start, end: start + length });
		spans.set(group, list);
	};
	const per = (count: number) => Math.max(1, Math.floor(wordsPerSection / count));
	for (const section of isMarkedUp ? model.sections : []) {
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
const decorations = params.has("decorate") ? decorate(num("decorate", 1) > 0) : null;

/** A badge on every section's word 42 and, with `goal`, the goal line after that word. */
function overlay() {
	const layer = createOverlays(renderer.root, layout);
	layer.setBadges(
		model.sections.map((s) => ({ word: s.startWord + 42, color: "firebrick", initial: "A" })),
	);
	if (params.has("goal")) layer.setGoal({ word: num("goal", 0), label: "40%", isMet: false });
	if (params.has("ruler")) {
		layer.ruler.setLines(num("ruler", 1));
		layer.ruler.setReading(controller.word());
		controller.subscribe((word) => layer.ruler.setReading(word));
	}
	return layer;
}
const overlays = params.has("overlays") ? overlay() : null;

/** RSVP and read aloud as the shell drives them, so a spec plays them without the views. */
const voiceMoves: number[] = [];
const playback = {
	rsvp: createRsvpBridge(controller),
	voice: createVoiceBridge(controller, (word) => voiceMoves.push(word)),
	voiceMoves,
};

/** `follow`: a paired device's position as the session decides it, with the toast it offers. */
function pairedDevice() {
	const toasts = document.createElement("div");
	document.body.append(toasts);
	createRoot(toasts).render(createElement(Toaster, { dark: false }));
	const stamps = {
		isFromElsewhereOnDevice: () => false,
		isOthers: () => true,
		lastWord: () => null,
	};
	const follow = createExternalFollow({
		wordCount: model.wordChars.length,
		seenRev: 0,
		durableWord: start,
		controller,
		writer,
		isShown: () => true,
		stamps,
	});
	const deferred = deferredWhileBusy(controller, follow, () => false, stamps);
	return { device: (word: number, rev: number) => deferred.device(word, rev) };
}
const paired = params.has("follow") ? pairedDevice() : null;

const selections: (WordSelection | null)[] = [];
if (params.has("input")) {
	attachInput(host, layout, {
		wordTap: mode === "page" ? undefined : controller.tapWord,
		twoFingerTap: () => {},
		selection: (shown) => selections.push(shown?.words ?? null),
		edgeTurn:
			mode === "page" ? (side) => (layout as PageLayout).turnTowards(side, true) : undefined,
		edgeScroll:
			mode === "page"
				? undefined
				: (dy) => {
						(host.querySelector(".lf-scroll") as HTMLElement).scrollTop += dy;
					},
		swipe: mode === "page" ? (side) => void (layout as PageLayout).turnTowards(side) : undefined,
	});
}

Object.assign(window, {
	harness: {
		mode,
		opened,
		layout,
		controller,
		/** The view's unmount, as the reader's leave does it. */
		detach,
		api,
		chapters: chaptersOf(model),
		/** The search modal's matches as the reader marks them. */
		search: (query: string) => searchHits(model.text, model.wordChars, query, -1),
		clock,
		saves,
		relayouts,
		model,
		sections: model.sections.length,
		decorations,
		overlays,
		selections,
		playback,
		paired,
		/** A reader settings change: new CSS on the host, then the relayout the shell does. */
		typography(change: Partial<Typography>) {
			typography = { ...typography, ...change };
			applyTypography(host, typography);
			layout.relayout();
		},
	},
});
document.body.dataset.ready = "1";
