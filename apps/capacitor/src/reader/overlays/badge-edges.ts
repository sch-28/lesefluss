/**
 * The page clip has no gutter for a badge's overhang: on a column's first line it would cut the disc
 * above the word, at a page's left edge left of it. There the badge moves inside instead.
 * Measured within the chunk, not on screen, so it holds on every page of the strip, not only the
 * one shown when the badges were placed.
 */
export function keepBadgeInClip(el: HTMLElement, word: DOMRect, chunk: Element | null | undefined) {
	const box = chunk?.getBoundingClientRect();
	el.classList.toggle("lf-badge-low", !!box && word.top - box.top < word.height / 2);
	const gap = chunk instanceof HTMLElement ? Number.parseFloat(chunk.style.columnGap) || 0 : 0;
	const pageStride = box && chunk?.closest(".lf-pages-clip") ? box.width + gap : 0;
	el.classList.toggle(
		"lf-badge-start",
		pageStride > 0 && (word.left - (box?.left ?? 0)) % pageStride < word.height / 2,
	);
}
