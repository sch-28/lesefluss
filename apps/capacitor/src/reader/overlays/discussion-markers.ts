import type { MountedSection, ReaderLayout } from "../layouts/layout";
import { blockOf } from "./block-of";

export type DiscussionMarker = { word: number; count: number };

export type DiscussionMarkers = {
	/** One marker per block, keyed by a word of that block. */
	set(markers: readonly DiscussionMarker[]): void;
	/** The word of the marker whose touch target holds this point; the layer itself lets taps through. */
	markerAt(x: number, y: number): number | null;
	/** The one listener (a later call replaces it), told the placed markers' words at each placing. */
	onShown(listener: ((words: readonly number[]) => void) | null): void;
	dispose(): void;
};

const TARGET_PX = 44;

/** The box of the block's last line of text, where its words end. */
function lastLineOf(block: HTMLElement): DOMRect | null {
	const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	let last: Text | null = null;
	for (let node = walker.nextNode(); node; node = walker.nextNode())
		if ((node as Text).data.trim()) last = node as Text;
	if (!last) return null;
	const range = block.ownerDocument.createRange();
	range.setStart(last, 0);
	range.setEnd(last, last.data.trimEnd().length);
	return [...range.getClientRects()].filter((r) => r.width > 0).at(-1) ?? null;
}

/** After the block's last word, or, when that line leaves no room in its column, at the
 * column's right edge one line lower: never over the block's words. */
function placeAtBlockEnd(el: HTMLElement, block: HTMLElement, origin: DOMRect): boolean {
	const line = lastLineOf(block);
	const column = [...block.getClientRects()].at(-1);
	if (!line || !column) return false;
	const { width, height } = el.getBoundingClientRect();
	const gap = line.height / 4;
	const fits = line.right + gap + width <= column.right;
	const left = fits ? line.right + gap : column.right - width;
	const top = fits ? line.top + (line.height - height) / 2 : line.bottom;
	el.style.left = `${left - origin.left}px`;
	el.style.top = `${top - origin.top}px`;
	return true;
}

/**
 * The buddy read's comment markers, "💬 N" at the end of each block that holds
 * items, in a layer of their own beside the sections: the text never moves.
 */
export function createDiscussionMarkers(
	root: HTMLElement,
	layout: Pick<ReaderLayout, "onSectionsChange">,
): DiscussionMarkers {
	const doc = root.ownerDocument;
	const layer = doc.createElement("div");
	layer.className = "lf-discussion-layer";
	layer.dataset.nc = "";
	layer.setAttribute("aria-hidden", "true");
	let sections: readonly MountedSection[] = [];
	let markers: readonly DiscussionMarker[] = [];
	let disposed = false;
	let shownTo: ((words: readonly number[]) => void) | null = null;

	const place = () => {
		if (disposed) return;
		if (layer.parentNode !== root) root.append(layer);
		const origin = root.getBoundingClientRect();
		const placed = markers.flatMap(({ word, count }) => {
			const block = blockOf(sections, word);
			if (!block) return [];
			const el = doc.createElement("span");
			el.className = "reader-discussion-marker lf-discussion";
			el.dataset.word = String(word);
			el.textContent = `💬 ${count}`;
			return [{ el, block }];
		});
		// In the layer first: a marker is measured to find whether it fits after the last word.
		layer.replaceChildren(...placed.map(({ el }) => el));
		for (const { el, block } of placed) if (!placeAtBlockEnd(el, block, origin)) el.remove();
		shownTo?.([...layer.children].map((el) => Number(el.getAttribute("data-word"))));
	};

	const stop = layout.onSectionsChange((next) => {
		sections = next;
		place();
	});

	return {
		set(next) {
			markers = next;
			place();
		},
		markerAt(x, y) {
			let nearest: { word: number; distance: number } | null = null;
			for (const el of layer.querySelectorAll<HTMLElement>(".lf-discussion")) {
				const r = el.getBoundingClientRect();
				const dx = Math.abs(x - (r.left + r.width / 2));
				const dy = Math.abs(y - (r.top + r.height / 2));
				if (dx > Math.max(r.width, TARGET_PX) / 2 || dy > Math.max(r.height, TARGET_PX) / 2)
					continue;
				const distance = Math.hypot(dx, dy);
				if (!nearest || distance < nearest.distance)
					nearest = { word: Number(el.dataset.word), distance };
			}
			return nearest?.word ?? null;
		},
		onShown(listener) {
			shownTo = listener;
		},
		dispose() {
			disposed = true;
			stop();
			layer.remove();
		},
	};
}
