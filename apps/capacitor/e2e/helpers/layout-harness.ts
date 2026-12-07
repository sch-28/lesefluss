import type { Page } from "@playwright/test";

export const HARNESS_PATH = "/reader/layouts/__harness__/index.html";

/** The first word of a synthetic-book section: each holds a 2-word heading and `words` words. */
export const sectionStart = (section: number, words: number) => section * (words + 2);

export async function openHarness(page: Page, params: Record<string, string | number>) {
	const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
	await page.goto(`${HARNESS_PATH}?${query}`);
	await page.waitForSelector("body[data-ready='1']");
}

/**
 * The word drawn at a screen point, read by the browser's hit test and the
 * `w<index>` token under it, not by the layout.
 */
export function wordAt(page: Page, x: number, y: number) {
	return page.evaluate(
		([px, py]) => {
			const caret = document.caretRangeFromPoint(px, py);
			const node = caret?.startContainer;
			if (!node || node.nodeType !== Node.TEXT_NODE) return null;
			const text = node.textContent ?? "";
			let from = caret.startOffset;
			while (from > 0 && text[from - 1] !== " " && text[from - 1] !== "\n") from--;
			const match = /^w(\d+)/.exec(text.slice(from));
			return match ? Number(match[1]) : null;
		},
		[x, y] as const,
	);
}

/** The first word on the page or at the scroll viewport's top, by hit test. */
export function firstVisibleWord(page: Page) {
	return page.evaluate(() => {
		const box = (
			document.querySelector(".lf-scroll") ?? document.querySelector(".lf-pages-clip")
		)?.getBoundingClientRect();
		if (!box) return null;
		const walker = document.createTreeWalker(
			document.querySelector(".lf-reader") as Node,
			NodeFilter.SHOW_TEXT,
		);
		const range = document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.textContent ?? "";
			for (const match of text.matchAll(/w(\d+)/g)) {
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const rect = range.getClientRects()[0];
				if (!rect) break;
				const inside =
					rect.left >= box.left - 1 &&
					rect.right <= box.right + 1 &&
					rect.top + rect.height / 2 >= box.top &&
					rect.bottom <= box.bottom + 1;
				if (inside) return Number(match[1]);
			}
		}
		return null;
	});
}

/** Every word index drawn inside the page box, in reading order. */
export function wordsOnPage(page: Page) {
	return page.evaluate(() => {
		const box = document.querySelector(".lf-pages-clip")?.getBoundingClientRect();
		const root = document.querySelector(".lf-reader");
		if (!box || !root) return [];
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		const words: number[] = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.textContent ?? "";
			for (const match of text.matchAll(/w(\d+)/g)) {
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const rect = range.getClientRects()[0];
				if (!rect) continue;
				const mid = rect.left + rect.width / 2;
				const middle = rect.top + rect.height / 2;
				if (mid >= box.left && mid <= box.right && middle >= box.top && middle <= box.bottom)
					words.push(Number(match[1]));
			}
		}
		return words;
	});
}

export type HarnessWindow = Window & {
	harness: {
		mode: "scroll" | "page";
		opened: Promise<number>;
		// biome-ignore lint/suspicious/noExplicitAny: the harness API is the page's, typed in harness.ts
		layout: any;
		controller: {
			word(): number;
			kept(): { word: number; offsetPx: number };
			isSettling(): boolean;
		};
		saves: { word: number; source: string }[];
		relayouts: { count: number };
		clock: { advance(ms: number): void };
		sections: number;
		decorations: {
			rangeCount(section?: number): number;
			setActiveWord(word: number | null): void;
		} | null;
		selections: ({ start: number; end: number } | null)[];
	};
};

export type TopShifts = {
	topChanges: number;
	trims: number;
	prepends: number;
	maxMounted: number;
	maxShift: number;
};

/**
 * Measures the word near the viewport top right before and right after each
 * change to the top section (the change and its compensation run in one task),
 * and again at the next presented frame, so a late shift counts too.
 */
export const topShiftTracker = () => {
	const flow = document.querySelector(".lf-reader") as HTMLElement;
	const mountedCount = () => flow.querySelectorAll(":scope > .lf-section").length;
	const viewport = document.querySelector(".lf-scroll") as HTMLElement;
	const track = {
		topChanges: 0,
		trims: 0,
		prepends: 0,
		maxMounted: 0,
		maxShift: 0,
	};
	track.maxMounted = mountedCount();
	type Ref = { node: Node; offset: number; top: number };
	let ref: Ref | null = null;
	/** Its own ref: a scrollend between the change and the next frame re-snaps `ref`. */
	let afterChange: Ref | null = null;
	const topOf = (node: Node, offset: number) => {
		const range = document.createRange();
		range.setStart(node, offset);
		range.setEnd(node, offset + 1);
		return range.getBoundingClientRect().top;
	};
	const snap = () => {
		const box = viewport.getBoundingClientRect();
		const caret = document.caretRangeFromPoint(box.left + box.width / 2, box.top + 40);
		ref = caret ? { node: caret.startContainer, offset: caret.startOffset, top: 0 } : null;
		if (ref) ref.top = topOf(ref.node, ref.offset);
	};
	const shiftOf = (at: Ref | null) =>
		at?.node.isConnected ? Math.abs(topOf(at.node, at.offset) - at.top) : 0;
	new MutationObserver((records) => {
		// The scroll layout's reserve box stays first: a section right after it is at the top.
		const atTop = records.filter(
			(r) =>
				r.previousSibling === null ||
				(r.previousSibling as Element).classList?.contains("lf-spacer"),
		);
		track.trims += atTop.filter((r) => r.removedNodes.length > 0).length;
		track.prepends += atTop.filter((r) => r.addedNodes.length > 0).length;
		track.maxMounted = Math.max(track.maxMounted, mountedCount());
		if (atTop.length === 0 || !ref) return;
		track.topChanges++;
		track.maxShift = Math.max(track.maxShift, shiftOf(ref));
		afterChange = { ...ref, top: topOf(ref.node, ref.offset) };
	}).observe(flow, { childList: true });
	document.addEventListener("scrollend", snap, { capture: true });
	// Ahead of the layout's own scroll handler: a change it makes mid-scroll is measured from here.
	document.addEventListener("scroll", snap, { capture: true });
	const frame = () => {
		track.maxShift = Math.max(track.maxShift, shiftOf(afterChange));
		afterChange = null;
		snap();
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
	(window as unknown as { track: typeof track }).track = track;
};
