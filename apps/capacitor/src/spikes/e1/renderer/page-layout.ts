import { type BookModel, sectionOfWord } from "./book-model";
import { type Layout, rectInside } from "./layout";
import type { PositionController } from "./position-controller";
import { renderSection, wordAtPoint, wordRect } from "./text-dom";

const GAP = 48;

export type PageLayout = Layout & {
	/** A user page turn: moves one page and saves the page's first word. */
	turn(dir: 1 | -1): void;
	page(): number;
};

/**
 * Page layout: one section in CSS columns (column-fill auto), moved by
 * translateX. A page's first word comes from a caret hit at its top-left
 * corner, so it is whatever the engine laid out there, never an estimate.
 */
export function createPageLayout(
	model: BookModel,
	controller: PositionController,
	host: HTMLElement,
): PageLayout {
	const viewport = document.createElement("div");
	viewport.className = "spike-page";
	const flow = document.createElement("div");
	flow.className = "spike-columns";
	viewport.append(flow);
	host.append(viewport);

	let section = -1;
	let page = 0;
	let pageCount = 1;

	const stride = () => viewport.clientWidth + GAP;

	const sizeColumns = () => {
		flow.style.height = `${viewport.clientHeight}px`;
		flow.style.columnWidth = `${viewport.clientWidth}px`;
		flow.style.columnGap = `${GAP}px`;
	};

	const countPages = () => {
		const last = flow.lastElementChild?.lastElementChild;
		const rects = last?.getClientRects();
		const right = rects?.length ? rects[rects.length - 1].right : 0;
		const left = flow.getBoundingClientRect().left;
		pageCount = Math.max(1, Math.ceil((right - left) / stride()));
	};

	const show = (index: number) => {
		if (index === section) return;
		section = index;
		flow.replaceChildren(renderSection(model, model.sections[index]));
		countPages();
	};

	const place = () => {
		flow.style.transform = `translateX(${-page * stride()}px)`;
	};

	const wordVisible = (word: number) => {
		const rect = wordRect(model, flow, word);
		return !!rect && rectInside(rect, viewport.getBoundingClientRect());
	};

	/** At least half the word's line inside, so a sliver at the top edge is not where the reader is. */
	const wordMostlyVisible = (word: number) => {
		const rect = wordRect(model, flow, word);
		return (
			!!rect &&
			rectInside(rect, viewport.getBoundingClientRect()) &&
			rect.top + rect.height / 2 >= viewport.getBoundingClientRect().top
		);
	};

	/** A caret hit in the gap after a line or column snaps to the word before it, which is off screen. */
	const firstVisibleWord = () => {
		const box = viewport.getBoundingClientRect();
		const hit = wordAtPoint(model, box.left + 1, box.top + 2, box.height);
		if (hit === null) return null;
		for (let w = hit; w < Math.min(hit + 40, model.wordChars.length); w++) {
			if (wordMostlyVisible(w)) return w;
		}
		return hit;
	};

	const seek = (word: number) => {
		show(sectionOfWord(model, word).index);
		page = 0;
		place();
		const rect = wordRect(model, flow, word);
		if (!rect) return;
		page = Math.max(0, Math.floor((rect.left - flow.getBoundingClientRect().left + 1) / stride()));
		place();
	};

	const turn = (dir: 1 | -1) => {
		if (controller.owner() !== "view") return;
		const next = page + dir;
		if (next >= pageCount) {
			if (section >= model.sections.length - 1) return;
			show(section + 1);
			page = 0;
		} else if (next < 0) {
			if (section <= 0) return;
			show(section - 1);
			page = pageCount - 1;
		} else {
			page = next;
		}
		place();
		const w = firstVisibleWord();
		if (w !== null) controller.navigate(w, "page-turn", "view");
	};

	const relayout = () => {
		sizeColumns();
		countPages();
		seek(controller.word());
	};

	let lastWidth = 0;
	let lastHeight = 0;
	const resize = new ResizeObserver(([entry]) => {
		const { width, height } = entry.contentRect;
		if (width === lastWidth && height === lastHeight) return;
		const first = lastWidth === 0;
		lastWidth = width;
		lastHeight = height;
		if (!first) relayout();
	});
	resize.observe(viewport);

	sizeColumns();
	seek(controller.word());

	return {
		seek,
		follow(word) {
			const rect = wordRect(model, flow, word);
			if (!rect || !rectInside(rect, viewport.getBoundingClientRect())) seek(word);
		},
		firstVisibleWord,
		isVisible: wordVisible,
		relayout,
		mountedSections: () => 1,
		turn,
		page: () => page,
		destroy() {
			resize.disconnect();
			viewport.remove();
		},
	};
}
