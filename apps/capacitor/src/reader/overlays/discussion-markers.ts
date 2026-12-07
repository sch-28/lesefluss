import type { MountedSection, ReaderLayout } from "../layouts/layout";
import { clearRooms, placeAtBlockEnd } from "./block-end";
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

/**
 * The buddy read's comment markers, "💬 N" at the end of each block that holds
 * items, in a layer of their own beside the sections. Only a block whose last
 * line is full grows, by the marker's height below its words.
 */
export function createDiscussionMarkers(
	root: HTMLElement,
	layout: Pick<ReaderLayout, "onSectionsChange" | "relayout">,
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
	let roomed = new Set<HTMLElement>();
	let relayoutQueued = false;

	/** A grown block moves the text after it: the layout lays out again and keeps the reader's word. */
	const relayoutOnce = () => {
		if (relayoutQueued) return;
		relayoutQueued = true;
		queueMicrotask(() => {
			relayoutQueued = false;
			if (!disposed) layout.relayout();
		});
	};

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
		clearRooms(root);
		const nextRoomed = new Set<HTMLElement>();
		for (const { el, block } of placed) {
			const at = placeAtBlockEnd(el, block, origin);
			if (at === null) el.remove();
			else if (at === "below") nextRoomed.add(block);
		}
		const changed =
			nextRoomed.size !== roomed.size || [...nextRoomed].some((block) => !roomed.has(block));
		roomed = nextRoomed;
		if (changed) relayoutOnce();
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
			clearRooms(root);
		},
	};
}
