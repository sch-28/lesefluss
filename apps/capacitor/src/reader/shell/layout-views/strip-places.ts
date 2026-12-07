import type { StripPlace } from "../../pages/strip-geometry";
import type { PagePositions } from "./page-positions";

/** A position's place on the strip and back: a linked page's words spread evenly down the page. */
export function stripPlaces(positions: PagePositions) {
	const clamp = (index: number) => Math.min(positions.pageCount - 1, Math.max(0, index));
	return {
		placeOf(word: number): StripPlace {
			const page = clamp(positions.pageOf(word));
			const start = positions.startOf(page);
			if (start === null) return { page, fraction: 0 };
			const span = positions.endOf(page) - start;
			return { page, fraction: Math.min(Math.max(word - start, 0), span - 1) / span };
		},
		/** The word at the place; null on an unlinked page, which holds none. */
		wordAt({ page, fraction }: StripPlace): number | null {
			const start = positions.startOf(page);
			if (start === null) return null;
			const span = positions.endOf(page) - start;
			return start + Math.min(span - 1, Math.floor(fraction * span));
		},
	};
}
