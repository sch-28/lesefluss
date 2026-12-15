import type { StripPlace } from "../../pages/strip-geometry";
import type { WordTops } from "../../pages/word-top";
import type { KeptWord } from "../../position/types";

/**
 * A jump lands at its word's own line where the page's words are read: the even spread down
 * the page can put a lower line under the chrome (LESE-413.8). Read later, `relayout` re-aims
 * the jump there. Only jumps: a kept offset is measured from the even spread.
 */
export function stripWordAim(
	placeOf: (word: number) => StripPlace,
	wordTops: WordTops | undefined,
	relayout: () => void,
) {
	return (kept: KeptWord): StripPlace => {
		const place = placeOf(kept.word);
		if (!kept.opening || !wordTops) return place;
		const top = wordTops.topOf(place.page, kept.word);
		if (top !== null) return { page: place.page, fraction: top };
		void wordTops.load(place.page).then(() => {
			if (wordTops.topOf(place.page, kept.word) !== null) relayout();
		});
		return place;
	};
}
