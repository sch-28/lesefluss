import { formatPercent } from "@/utils/format-percent";
import type { PositionController } from "../position/types";
import { wordPercent } from "./browse-strip";

export const percentOf = (wordCount: number) => (word: number) =>
	formatPercent(wordPercent(word, wordCount));

/**
 * The two places the leave question names, or null when they name one place: the same word, the
 * same page, or percents equal even to a tenth. Leaving then keeps the saved place (LESE-414.1).
 * `shown` names the page on screen: an unlinked page's browse keeps the saved word, so no word does.
 */
export function leaveSpots(
	browsed: number,
	saved: number,
	wordCount: number,
	placeOf?: (word: number) => string,
	shown?: string,
): { browsed: string; saved: string } | null {
	const named = (browsedAs: string, savedAs: string) =>
		browsedAs === savedAs ? null : { browsed: browsedAs, saved: savedAs };
	if (browsed === saved)
		return placeOf && shown !== undefined ? named(shown, placeOf(saved)) : null;
	if (placeOf) return named(placeOf(browsed), placeOf(saved));
	const whole = percentOf(wordCount);
	const tenth = (word: number) => formatPercent(wordPercent(word, wordCount), 1);
	return named(whole(browsed), whole(saved)) ?? named(tenth(browsed), tenth(saved));
}

/** The leave question's places while the controller browses, else null. */
export function spotsToAsk(
	controller: Pick<PositionController, "kept" | "browseAnchor"> | undefined,
	wordCount: number,
	placeOf?: (word: number) => string,
	shown?: string,
) {
	const anchor = controller?.browseAnchor();
	if (!controller || !anchor) return null;
	return leaveSpots(controller.kept().word, anchor.word, wordCount, placeOf, shown);
}
