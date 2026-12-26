import type { PageTurnStyle, ReaderColumns, ReaderTextWidth } from "@lesefluss/core";
import type { BookRenderer } from "../book-renderer";
import { sectionOfWord } from "../model/book-model";
import type { KeptWord } from "../position/controller";
import { endPage } from "./book-end";
import { type YieldToBrowser, yieldToBrowser } from "./idle";
import { relayoutOnImageDecode } from "./image-relayout";
import {
	claimRoot,
	firstWordWhere,
	lineRectOf,
	type MountedSection,
	type NavigationSink,
	type ReaderLayout,
	rectsInSections,
	sectionsEmitter,
	type WordSpan,
} from "./layout";
import {
	type Chunk,
	keepHeadingsWithNext,
	styleChunk,
	unwrapChunks,
	wrapChunks,
} from "./page-chunks";
import { keyTurn, readsRightToLeft, tapTurn, turnOfSide } from "./page-direction";
import { createPageDrags, type DragTurn } from "./page-drag";
import { measuredGeometry, type PageGeometry, pageCountOf, tapZone } from "./page-geometry";
import { createStripMover } from "./page-move";
import { chunkScreens, pagesInSpan, type SpanPages } from "./page-screens";
import { wheelTurns } from "./page-wheel";

export type PageLayoutOptions = {
	/** The reader's side margin in px; several columns widen it. */
	margin?: number;
	columns?: { columns?: ReaderColumns; textWidth?: ReaderTextWidth };
	/** Off on e-ink and with reduced motion; off, a drag turns on release as a swipe. */
	animate?: boolean;
	turnStyle?: PageTurnStyle;
	tapZones?: import("@lesefluss/core").TapZonePreset;
	chunkWords?: number;
	yieldToBrowser?: YieldToBrowser;
};

export type PageLayout = ReaderLayout & {
	/** The page after the book's last one: see `endPage`. */
	end: HTMLElement;
	/** Forward or back one page; false at either end of the book. A `quiet` turn (a selection drag's) tells the sink nothing, so it saves and browses nothing. */
	turn(direction: 1 | -1, quiet?: boolean): boolean;
	/** A turn toward a side of the screen (a swipe's, a drag held at an edge): `turn` read through the section's direction. */
	turnTowards(side: 1 | -1, quiet?: boolean): boolean;
	/** A turn toward `side` the finger holds; null where none can follow it (animation off, the book's end). */
	beginDrag(side: 1 | -1): DragTurn | null;
	setAnimate(animate: boolean): void;
	/** Section, chunk and page on screen, for tests. */
	where(): { section: number; chunk: number; page: number; pages: number };
	/** The screen on show within a span of words and the span's screens; read only. */
	pagesIn(span: WordSpan): SpanPages | null;
};

type Placed = MountedSection & { chunks: Chunk[] };

/**
 * One chunk of CSS columns at a time, moved page by page (see `createStripMover`).
 * The layout never picks a word: a turn reports to the sink, which samples
 * the new page's first word, and every relayout ends in the sink's re-seek.
 */
export function createPageLayout(
	renderer: BookRenderer,
	options: PageLayoutOptions = {},
): PageLayout {
	const yieldNow = options.yieldToBrowser ?? yieldToBrowser;
	let animate = options.animate ?? true;
	const { model, root: strip } = renderer;
	const doc = strip.ownerDocument;
	const releaseRoot = claimRoot(renderer, () => {
		destroyed = true;
		sink = null;
		stopImageRelayout();
		resize.disconnect();
		unplace();
		mover.reset();
		strip.remove();
	});
	const view = doc.createElement("div");
	Object.assign(view, { className: "lf-pages", tabIndex: 0 });
	view.setAttribute("role", "group");
	const clip = doc.createElement("div");
	clip.className = "lf-pages-clip";
	const end = endPage(doc);
	clip.append(strip, end.el);
	view.append(clip);
	const rtl = () => clip.style.direction === "rtl";
	const mover = createStripMover(strip, clip, rtl);

	let placed: Placed | null = null;
	const sections = sectionsEmitter(() => (placed ? [placed] : []));
	let chunk = 0;
	let page = 0;
	let pages = 1;
	let geometry: PageGeometry | null = null;
	let sink: NavigationSink | null = null;
	let destroyed = false;

	const current = () => placed?.chunks[chunk] ?? null;

	const measure = () => {
		if (!placed) return;
		geometry = measuredGeometry(view, options.margin ?? 16, options.columns);
		view.style.width = `${geometry.width}px`;
		view.style.paddingInline = `${geometry.margin}px`;
		const height = clip.clientHeight;
		for (const c of placed.chunks) styleChunk(c.el, geometry, height);
		const shown = current();
		if (!shown) return;
		keepHeadingsWithNext(shown.el, geometry.columnStride, rtl());
		pages = pageCountOf(shown.el.scrollWidth, geometry.pageStride);
		page = Math.min(page, pages - 1);
	};

	const moveStrip = (withAnimation: boolean) =>
		mover.move(page, pages, geometry?.pageStride ?? 0, withAnimation && animate);

	const showChunk = (index: number) => {
		if (!placed) return;
		placed.chunks.forEach((c, k) => {
			c.el.hidden = k !== index;
		});
		chunk = index;
		page = 0;
		measure();
		sections.emit();
	};

	const unplace = () => {
		if (!placed) return;
		unwrapChunks(placed.el, placed.chunks);
		placed.el.remove();
		placed = null;
		sections.emit();
	};

	/** Builds a neighbour section while the reader reads this one, so a turn into it renders nothing. */
	const prebuild = async (index: number) => {
		await yieldNow();
		for (const next of [index + 1, index - 1]) {
			if (destroyed || placed?.index !== index) return;
			if (next >= 0 && next < model.sections.length) renderer.section(next);
			await yieldNow();
		}
	};

	const placeSection = (index: number) => {
		if (placed?.index === index) return placed;
		unplace();
		const { el, textMap } = renderer.section(index);
		strip.replaceChildren(el);
		clip.style.direction = readsRightToLeft(el) ? "rtl" : "";
		const chunks = wrapChunks(el, textMap.section, options.chunkWords);
		placed = { index, el, textMap, chunks };
		chunk = -1;
		sections.emit();
		void prebuild(index);
		return placed;
	};

	const { pageOfRect, pageOfWord } = chunkScreens(() => ({
		placed,
		shown: current(),
		stride: geometry?.pageStride ?? null,
		rtl: rtl(),
	}));

	/** The first word of the current chunk on `at` or a later page. */
	const firstWordFrom = (at: number) => {
		const shown = current();
		if (!shown || !placed) return null;
		const section = placed;
		return firstWordWhere(shown.startWord, shown.endWord, (w) => {
			const rect = lineRectOf(section, w);
			return !rect || pageOfRect(rect) >= at;
		});
	};

	function goToWord(kept: KeptWord): number | null {
		drags.drop();
		end.close();
		const atBookStart = !kept.word && !kept.offsetPx;
		const section = placeSection(atBookStart ? 0 : sectionOfWord(model, kept.word).index);
		const k = Math.max(
			0,
			section.chunks.findIndex((c) => kept.word >= c.startWord && kept.word < c.endWord),
		);
		if (k !== chunk || section.chunks[k].el.hidden) showChunk(k);
		page = atBookStart ? 0 : Math.min(Math.max(pageOfWord(kept.word) ?? 0, 0), pages - 1);
		moveStrip(false);
		return null;
	}

	function turn(direction: 1 | -1, quiet = false): boolean {
		if (!placed) return false;
		// A page still settling from a drag lands first, so the turn starts from the page shown.
		if (!quiet) drags.land();
		if (end.isOpen()) {
			if (direction < 0) end.close();
			return direction < 0;
		}
		// A tap or key turns the page as a drag would in the Page style: lifted off, not slid.
		const lifted =
			!quiet &&
			animate &&
			options.turnStyle === "page" &&
			drags.begin(direction, turnOfSide(direction, rtl()));
		if (lifted) {
			lifted.play();
			return true;
		}
		const target = page + direction;
		let slideMs = 0;
		if (target >= 0 && target < pages) {
			page = target;
			// The selection extends at once onto the new page, so it must not be mid-slide.
			slideMs = moveStrip(!quiet);
		} else {
			const nextChunk = chunk + direction;
			if (nextChunk >= 0 && nextChunk < placed.chunks.length) {
				showChunk(nextChunk);
			} else {
				const nextSection = placed.index + direction;
				if (nextSection < 0 || nextSection >= model.sections.length) {
					if (direction > 0 && !quiet) end.openIfFilled();
					return false;
				}
				const section = placeSection(nextSection);
				showChunk(direction > 0 ? 0 : section.chunks.length - 1);
			}
			if (direction < 0) page = pages - 1;
			moveStrip(false);
		}
		if (!quiet) sink?.turn(slideMs);
		return true;
	}

	const relayout = () => {
		drags.settle();
		measure();
		moveStrip(false);
		sink?.relayout();
		sections.emit();
	};

	const onKey = (event: KeyboardEvent) => {
		const direction = keyTurn(event, rtl());
		if (!direction) return;
		event.preventDefault();
		turn(direction);
	};

	const onClick = (event: MouseEvent) => {
		if ((event.target as Element | null)?.closest("a, img, button")) return;
		const zone = tapZone(view.getBoundingClientRect(), event.clientX);
		if (zone) turn(tapTurn(zone, rtl(), options.tapZones));
	};
	const onWheel = wheelTurns(turn);
	const drags = createPageDrags(view, clip, options.turnStyle ?? "slide", turn, () =>
		sink?.turn(0),
	);

	const resize = new ResizeObserver(() => relayout());
	const onFontsLoaded = () => relayout();
	view.addEventListener("keydown", onKey);
	view.addEventListener("click", onClick);
	view.addEventListener("wheel", onWheel, { passive: false });
	const stopImageRelayout = relayoutOnImageDecode(view, relayout);
	doc.fonts?.addEventListener("loadingdone", onFontsLoaded);

	return {
		render(host) {
			host.append(view);
			resize.observe(host);
		},
		goToWord,
		height: () => clip.clientHeight,
		sample() {
			const word = firstWordFrom(page);
			return word === null ? null : { word, offsetPx: 0 };
		},
		offsetOf(word) {
			const shown = current();
			if (!shown || word < shown.startWord || word >= shown.endWord) return null;
			return pageOfWord(word) === page ? 0 : null;
		},
		visibleWords() {
			const start = firstWordFrom(page);
			const end = firstWordFrom(page + 1);
			return start === null || end === null ? null : { start, end: Math.max(end, start + 1) };
		},
		rectsFor: (span) => (placed ? rectsInSections([placed], span) : []),
		onUserNavigate(next) {
			sink = next;
			return () => {
				if (sink === next) sink = null;
			};
		},
		onSectionsChange: sections.subscribe,
		relayout,
		end: end.el,
		turn,
		turnTowards: (side, quiet) => turn(turnOfSide(side, rtl()), quiet),
		beginDrag: (side) =>
			animate && placed && !end.isOpen() ? drags.begin(turnOfSide(side, rtl()), side) : null,
		setAnimate(next) {
			animate = next;
		},
		where: () => ({ section: placed?.index ?? -1, chunk, page, pages }),
		pagesIn: (span) => pagesInSpan(span, current(), { page, pages }, pageOfWord),
		destroy() {
			drags.drop();
			releaseRoot();
			doc.fonts?.removeEventListener("loadingdone", onFontsLoaded);
			view.remove();
		},
	};
}
