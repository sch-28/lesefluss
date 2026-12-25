import { useEffect, useState } from "react";
import { isShownAt } from "./crop-box";
import type { PageRect } from "./page-content";
import type { OpenedHighlight } from "./page-highlights";
import { keptSpot } from "./page-pins";
import type { PageText } from "./page-text";
import type { Point } from "./page-zoom";
import { rotatedRect } from "./rotated-renderer";

/** A run of a page's words from `anchor` to `focus`, `moving` while an end is dragged; `opened` is a tapped highlight. */
export type PageSelection = {
	page: number;
	anchor: number;
	focus: number;
	moving?: boolean;
	opened?: OpenedHighlight;
};

export const spanOf = ({ anchor, focus }: PageSelection) => ({
	start: Math.min(anchor, focus),
	end: Math.max(anchor, focus),
});

const SURFACE_SELECTOR = "[data-text-surface]";
/** A press this close to a word, as a fraction of the page, is on it. */
const NEAR_X = 0.01;
const NEAR_Y = 0.006;

/**
 * The page's words as an invisible layer: no element per word, only a box the size of the page
 * that hit tests measure, and the selection's tint. Words are read once the page is idle, so a
 * turn draws first. A page with no text has no layer.
 */
export function PageTextLayer({
	text,
	index,
	selection,
}: {
	text: PageText;
	index: number;
	selection: PageSelection | null;
}) {
	const words = usePageWords(text, index);
	if (!words?.length) return null;
	const span = selection?.page === index ? spanOf(selection) : null;
	return (
		<div
			aria-hidden
			data-text-surface={index}
			data-testid="page-text-layer"
			className="pointer-events-none absolute inset-0"
		>
			{span &&
				words
					.slice(span.start, span.end + 1)
					.flatMap((word) => word.rects)
					.map((rect, i) => (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: a selection's boxes have no other identity
							key={i}
							data-testid="page-text-selected"
							className="lf-page-selected absolute rounded-xs"
							style={percentOf(rotatedRect(rect, text.rotation))}
						/>
					))}
		</div>
	);
}

export const percentOf = (rect: PageRect) => ({
	left: `${rect.x * 100}%`,
	top: `${rect.y * 100}%`,
	width: `${rect.width * 100}%`,
	height: `${rect.height * 100}%`,
});

export function usePageWords(text: PageText, index: number) {
	const [words, setWords] = useState(() => text.words(index));
	useEffect(() => {
		const known = text.words(index);
		setWords(known);
		if (known) return;
		let isLive = true;
		const idle = whenIdle(() =>
			text.load(index).then((loaded) => {
				if (isLive) setWords(loaded);
			}),
		);
		return () => {
			isLive = false;
			idle();
		};
	}, [text, index]);
	return words;
}

function whenIdle(run: () => void): () => void {
	if (typeof requestIdleCallback === "function") {
		const id = requestIdleCallback(run, { timeout: 500 });
		return () => cancelIdleCallback(id);
	}
	const id = setTimeout(run, 50);
	return () => clearTimeout(id);
}

/** A word of a page, by its index among the page's words. */
export type WordHit = { page: number; word: number };

/** The word under `at` (client px) on one of the pages inside `host`; null off every word. */
export function wordAt(host: HTMLElement | null, text: PageText, at: Point): WordHit | null {
	for (const surface of surfacesIn(host)) {
		const box = surface.getBoundingClientRect();
		if (at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom) continue;
		if (!isShownAt(surface, at)) continue;
		const page = Number(surface.dataset.textSurface);
		const words = text.words(page);
		const spot = spotOn(box, at, text);
		const word = words?.findIndex((w) => w.rects.some((rect) => isNear(rect, spot))) ?? -1;
		return word < 0 ? null : { page, word };
	}
	return null;
}

/** The word on `page` nearest `at`: on the line under it, else the nearest line's. */
export function wordNear(
	host: HTMLElement | null,
	text: PageText,
	page: number,
	at: Point,
): number | null {
	const surface = surfacesIn(host).find((el) => Number(el.dataset.textSurface) === page);
	const words = text.words(page);
	if (!surface || !words?.length) return null;
	const spot = spotOn(surface.getBoundingClientRect(), at, text);
	let best = 0;
	let bestDistance = Number.POSITIVE_INFINITY;
	words.forEach((word, i) => {
		for (const rect of word.rects) {
			const dx = Math.max(rect.x - spot.x, 0, spot.x - (rect.x + rect.width));
			const dy = Math.max(rect.y - spot.y, 0, spot.y - (rect.y + rect.height));
			// A line above or below is further than any word beside the finger on its own line.
			const distance = dy * 4 + dx;
			if (distance < bestDistance) {
				best = i;
				bestDistance = distance;
			}
		}
	});
	return best;
}

/** Where page `page`'s word `word` is on screen now, in client px. */
export function clientRectsOf(
	host: HTMLElement | null,
	text: PageText,
	page: number,
	word: number,
): DOMRect[] {
	const surface = surfacesIn(host).find((el) => Number(el.dataset.textSurface) === page);
	const rects = text.words(page)?.[word]?.rects;
	if (!surface || !rects) return [];
	const box = surface.getBoundingClientRect();
	return rects.map((rect) => {
		const shown = rotatedRect(rect, text.rotation);
		return new DOMRect(
			box.left + shown.x * box.width,
			box.top + shown.y * box.height,
			shown.width * box.width,
			shown.height * box.height,
		);
	});
}

const surfacesIn = (host: HTMLElement | null) =>
	host ? [...host.querySelectorAll<HTMLElement>(SURFACE_SELECTOR)] : [];

/** `at` on the unturned page, as fractions of it. */
const spotOn = (box: DOMRect, at: Point, text: PageText) =>
	keptSpot(
		{
			x: box.width > 0 ? (at.x - box.left) / box.width : 0,
			y: box.height > 0 ? (at.y - box.top) / box.height : 0,
		},
		text.rotation,
	);

const isNear = (rect: PageRect, spot: Point) =>
	spot.x >= rect.x - NEAR_X &&
	spot.x <= rect.x + rect.width + NEAR_X &&
	spot.y >= rect.y - NEAR_Y &&
	spot.y <= rect.y + rect.height + NEAR_Y;
