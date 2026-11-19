import { type BookModel, sectionOfWord } from "./book-model";
import { type Layout, rectInside } from "./layout";
import type { PositionController } from "./position-controller";
import { renderSection, wordAtPoint, wordRect } from "./text-dom";

const MAX_MOUNTED = 40;

/**
 * D4 scroll layout: real DOM per section, no virtualization. Sections append
 * below at any time; anything above the viewport (prepend, trim) changes only
 * at idle, with the scrollTop compensated in the same task, so the reader's
 * line never moves under the finger.
 */
export function createScrollLayout(
	model: BookModel,
	controller: PositionController,
	host: HTMLElement,
): Layout {
	const viewport = document.createElement("div");
	viewport.className = "spike-scroll";
	const flow = document.createElement("div");
	viewport.append(flow);
	host.append(viewport);

	let lo = 0;
	let hi = -1;
	let userIntent = false;
	let touching = false;

	const mountAround = (word: number) => {
		flow.replaceChildren();
		lo = sectionOfWord(model, word).index;
		hi = lo - 1;
		appendBelow();
		while (flow.offsetHeight < viewport.clientHeight * 3 && hi < model.sections.length - 1) {
			appendBelow();
		}
		if (lo > 0) prepend();
	};

	const appendBelow = () => {
		if (hi >= model.sections.length - 1) return;
		hi++;
		flow.append(renderSection(model, model.sections[hi]));
	};

	/**
	 * Changes above the viewport keep the last mounted section's top where it
	 * was. Rect deltas, not offsetHeight, so fractional heights do not creep.
	 */
	const keepingAnchor = (change: () => void) => {
		const anchor = flow.lastElementChild;
		const before = anchor?.getBoundingClientRect().top ?? 0;
		change();
		const after = anchor?.getBoundingClientRect().top ?? 0;
		viewport.scrollTop += after - before;
	};

	const prepend = () => {
		if (lo <= 0) return;
		lo--;
		keepingAnchor(() => flow.prepend(renderSection(model, model.sections[lo])));
	};

	const trimAbove = () => {
		while (hi - lo + 1 > MAX_MOUNTED) {
			const first = flow.firstElementChild as HTMLElement | null;
			if (!first || first.getBoundingClientRect().bottom > viewport.getBoundingClientRect().top)
				return;
			keepingAnchor(() => first.remove());
			lo++;
		}
	};

	const trimBelow = () => {
		while (hi - lo + 1 > MAX_MOUNTED) {
			const last = flow.lastElementChild as HTMLElement | null;
			if (!last || last.getBoundingClientRect().top < viewport.getBoundingClientRect().bottom)
				return;
			last.remove();
			hi--;
		}
	};

	const seek = (word: number) => {
		let rect = wordRect(model, flow, word);
		if (!rect) {
			mountAround(word);
			rect = wordRect(model, flow, word);
		}
		userIntent = false;
		if (!rect) return;
		viewport.scrollTop += rect.top - viewport.getBoundingClientRect().top;
	};

	const wordOffset = (word: number) => {
		const rect = wordRect(model, flow, word);
		return rect ? rect.top - viewport.getBoundingClientRect().top : null;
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
		const blockLeft = flow.firstElementChild?.firstElementChild?.getBoundingClientRect().left;
		const hit = wordAtPoint(model, (blockLeft ?? box.left) + 1, box.top + 2);
		if (hit === null) return null;
		for (let w = hit; w < Math.min(hit + 40, model.wordChars.length); w++) {
			if (wordMostlyVisible(w)) return w;
		}
		return hit;
	};

	const onScroll = () => {
		scrolledSincePress = true;
		unsettled = true;
		const remaining = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
		if (remaining < viewport.clientHeight * 2) {
			appendBelow();
			trimBelow();
		}
	};

	const idleShifts: number[] = [];
	const onIdle = () => {
		if (touching) {
			idleDuringTouch = true;
			return;
		}
		idleDuringTouch = false;
		unsettled = false;
		const loBefore = lo;
		const watched = firstVisibleWord();
		const topBefore = watched === null ? null : wordOffset(watched);
		if (viewport.scrollTop < viewport.clientHeight * 2) prepend();
		trimAbove();
		if (lo !== loBefore && watched !== null && topBefore !== null) {
			idleShifts.push((wordOffset(watched) ?? Number.NaN) - topBefore);
		}
		if (userIntent && controller.owner() === "view") {
			const w = firstVisibleWord();
			if (w !== null) controller.navigate(w, "scroll", "view");
		}
		userIntent = false;
	};

	const markIntent = () => {
		userIntent = true;
	};
	let scrolledSincePress = false;
	/** Scrolled since the last settle: a tap that stops a fling still owns the position the fling left. */
	let unsettled = false;
	let idleDuringTouch = false;
	/** A tap or click that moves nothing would otherwise leave intent armed for the next programmatic scroll. */
	const onPointerDown = () => {
		scrolledSincePress = unsettled;
		userIntent = true;
	};
	const onPointerUp = () => {
		if (!scrolledSincePress) userIntent = false;
	};
	const onTouchStart = () => {
		touching = true;
		scrolledSincePress = unsettled;
		userIntent = true;
	};
	const onTouchEnd = () => {
		touching = false;
		if (!scrolledSincePress) userIntent = false;
		// The scrollend that came while the finger was down will not repeat.
		else if (idleDuringTouch) onIdle();
	};

	viewport.addEventListener("scroll", onScroll, { passive: true });
	viewport.addEventListener("scrollend", onIdle);
	viewport.addEventListener("wheel", markIntent, { passive: true });
	viewport.addEventListener("keydown", markIntent);
	viewport.addEventListener("pointerdown", onPointerDown);
	viewport.addEventListener("pointerup", onPointerUp);
	viewport.addEventListener("touchstart", onTouchStart, { passive: true });
	viewport.addEventListener("touchend", onTouchEnd, { passive: true });
	viewport.addEventListener("touchcancel", onTouchEnd, { passive: true });
	viewport.tabIndex = 0;

	let lastWidth = 0;
	let lastHeight = 0;
	const resize = new ResizeObserver(([entry]) => {
		const { width, height } = entry.contentRect;
		if (width === lastWidth && height === lastHeight) return;
		const first = lastWidth === 0;
		lastWidth = width;
		lastHeight = height;
		if (!first) seek(controller.word());
	});
	resize.observe(viewport);

	mountAround(controller.word());
	seek(controller.word());

	return {
		seek,
		follow(word) {
			const rect = wordRect(model, flow, word);
			if (!rect || !rectInside(rect, viewport.getBoundingClientRect())) seek(word);
		},
		firstVisibleWord,
		isVisible: wordVisible,
		relayout: () => seek(controller.word()),
		mountedSections: () => hi - lo + 1,
		wordOffset,
		idleShifts: () => idleShifts.splice(0),
		destroy() {
			resize.disconnect();
			viewport.remove();
		},
	};
}
