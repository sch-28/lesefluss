import type { ReaderApi } from "@/pages/reader/reader-api/types";
import type { PositionController } from "../../position/types";

export function pagesApi(controller: PositionController, currentWord: () => number): ReaderApi {
	return {
		mode: "page",
		goToWord: (word) => controller.jump(word),
		currentWord,
		visibleWords: () => null,
		rectsFor: () => [],
		onUserNavigate: () => () => {},
	};
}
