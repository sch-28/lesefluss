import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { POSITIONS_PER_PAGE, pageOfPosition } from "../../pages/page-source";
import type { PositionController, PositionView } from "../../position/types";
import { barCues } from "../bar-cues";

export type PagesView = ReturnType<typeof attachPagesView>;

const noop = () => {};

/**
 * The page view's side of the controller. Only `turnTo`, the user's turn,
 * reports; a page shown for the controller (opening, a jump, Back) and any
 * resize or relayout write nothing.
 */
export function attachPagesView(
	controller: PositionController,
	pageCount: number,
	/** The position shown: the kept one on its page, a turned-to page's start. */
	onShow: (position: number) => void,
) {
	const clamp = (index: number) => Math.min(pageCount - 1, Math.max(0, index));
	let current = clamp(pageOfPosition(controller.word()));
	const show = (index: number, position = index * POSITIONS_PER_PAGE) => {
		current = index;
		onShow(pageOfPosition(position) === index ? position : index * POSITIONS_PER_PAGE);
	};
	const view: PositionView = {
		sample: () => ({ word: current * POSITIONS_PER_PAGE, offsetPx: 0 }),
		offsetOf: (word) => (pageOfPosition(word) === current ? 0 : null),
		seek(kept) {
			show(clamp(pageOfPosition(kept.word)), kept.word);
			return null;
		},
		height: () => 1,
	};
	const cues = barCues();
	const turnTo = (index: number) => {
		const to = clamp(index);
		if (to === current) return;
		show(to);
		cues.cue("hide");
		controller.turn();
	};
	const api: ReaderApi = {
		mode: "page",
		goToWord: (word) => controller.jump(word),
		currentWord: () => current * POSITIONS_PER_PAGE,
		visibleWords: () => null,
		rectsFor: () => [],
		onUserNavigate: () => noop,
	};
	return {
		api,
		turnTo,
		step: (by: 1 | -1) => turnTo(current + by),
		cue: cues.cue,
		onBarCue: cues.onBarCue,
		detach: controller.attach(view),
	};
}
