import { useMemo } from "react";
import type { HereWord } from "../pages/here-mark";
import type { PagePositions, ShownPage } from "./layout-views/page-positions";

/** The kept word's place on its page, for its mark; none on a page the reader only turned to. */
export function useHereWord(
	shown: ShownPage | null,
	positions: PagePositions | null,
	tokenizerVersion: HereWord["tokenizerVersion"],
): HereWord | null {
	const start = shown && positions?.startOf(shown.page);
	const kept = shown?.kept;
	return useMemo(
		() => (kept != null && start != null ? { nth: kept - start, tokenizerVersion } : null),
		[kept, start, tokenizerVersion],
	);
}
