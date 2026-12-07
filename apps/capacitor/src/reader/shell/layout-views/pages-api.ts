import type { ReaderApi } from "@/pages/reader/reader-api/types";
import type { PositionController } from "../../position/types";
import type { PagePositions } from "./page-positions";

/** A word jump (a chapter, a bookmark) browses to its word; on no linked page it goes to the page as `jumpTo` does. */
export function pagesApi(
	controller: PositionController,
	{ pageOf, startOf }: PagePositions,
	jumpTo: (page: number) => void,
	currentWord: () => number,
): ReaderApi {
	return {
		mode: "page",
		goToWord: (word) =>
			startOf(pageOf(word)) === null ? jumpTo(pageOf(word)) : controller.jump(word),
		currentWord,
		visibleWords: () => null,
		rectsFor: () => [],
		onUserNavigate: () => () => {},
	};
}
