import { formatPercent } from "@/utils/format-percent";
import type { PositionController } from "../position/types";
import { wordPercent } from "./browse-strip";

export const percentOf = (wordCount: number) => (word: number) =>
	formatPercent(wordPercent(word, wordCount));

/**
 * The two places the leave question names, or null when they name one place: the same word, the
 * same page, or percents equal even to a tenth. Leaving then keeps the saved place (LESE-414.1).
 */
export function leaveSpots(
	browsed: number,
	saved: number,
	wordCount: number,
	placeOf?: (word: number) => string,
): { browsed: string; saved: string } | null {
	if (browsed === saved) return null;
	const named = (name: (word: number) => string) => {
		const spots = { browsed: name(browsed), saved: name(saved) };
		return spots.browsed === spots.saved ? null : spots;
	};
	if (placeOf) return named(placeOf);
	return (
		named(percentOf(wordCount)) ?? named((word) => formatPercent(wordPercent(word, wordCount), 1))
	);
}

/** The leave question's places while the controller browses, else null. */
export function spotsToAsk(
	controller: Pick<PositionController, "kept" | "browseAnchor"> | undefined,
	wordCount: number,
	placeOf?: (word: number) => string,
) {
	const anchor = controller?.browseAnchor();
	if (!controller || !anchor) return null;
	return leaveSpots(controller.kept().word, anchor.word, wordCount, placeOf);
}
