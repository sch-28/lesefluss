import { createNavigateEmitter } from "../../pages/reader/reader-api/navigate-emitter";
import type { ReaderApi } from "../../pages/reader/reader-api/types";
import type { ReaderLayout } from "../layouts/layout";
import type { PositionController } from "../position/controller";

/**
 * The reader interface the reading features use, over one layout and the
 * book's controller. Word ranges here are inclusive; a layout's spans are not.
 */
export function createReaderApi(
	layout: ReaderLayout,
	controller: PositionController,
	mode: "scroll" | "page",
): ReaderApi & { dispose(): void } {
	const emitter = createNavigateEmitter();
	const stop = controller.subscribe((word, source) => emitter.emit(word, source));
	return {
		mode,
		goToWord: (word) => controller.jump(word),
		currentWord: () => controller.word(),
		visibleWords() {
			const span = layout.visibleWords();
			return span && span.end > span.start ? { first: span.start, last: span.end - 1 } : null;
		},
		rectsFor: ({ start, end }) => (end < start ? [] : layout.rectsFor({ start, end: end + 1 })),
		onUserNavigate: (cb) => emitter.subscribe(cb),
		dispose: stop,
	};
}
