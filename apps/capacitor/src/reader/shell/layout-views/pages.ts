import type { PositionController, PositionView } from "../../position/types";
import { barCues } from "../bar-cues";
import { type PagePositions, type PagesViewOptions, pagesApi, shownPage } from "./page-positions";

export type PagesView = ReturnType<typeof attachPagesView>;

/**
 * The page view's side of the controller. Only `turnTo` onto a linked page, the user's turn,
 * reports; a page shown for the controller (opening, a jump, Back), any resize or relayout, and a
 * turn onto an unlinked page write nothing.
 */
export function attachPagesView(
	controller: PositionController,
	positions: PagePositions,
	{ onShow, onLocal = () => {}, resumeAt = null }: PagesViewOptions,
) {
	const clamp = (index: number) => Math.min(positions.pageCount - 1, Math.max(0, index));
	let current = 0;
	let isLocal = false;
	let resume = resumeAt;
	const startHere = () => (isLocal ? null : positions.startOf(current));
	const show = (page: number, sought: number | null) => {
		current = page;
		onShow(shownPage(positions, page, sought, controller.kept().word));
	};
	const view: PositionView = {
		sample: () => {
			const start = startHere();
			return start === null ? null : { word: start, offsetPx: 0 };
		},
		offsetOf: (word) => (isLocal || positions.pageOf(word) === current ? 0 : null),
		seek(kept) {
			isLocal = resume?.word === kept.word && resume.page < positions.pageCount;
			if (!isLocal) onLocal(null);
			show(isLocal && resume ? resume.page : clamp(positions.pageOf(kept.word)), kept.word);
			resume = null;
			return null;
		},
		height: () => 1,
	};
	const cues = barCues();
	const turnTo = (index: number) => {
		const to = clamp(index);
		if (to === current) return;
		isLocal = positions.startOf(to) === null;
		show(to, null);
		cues.cue("hide");
		if (isLocal) return void onLocal({ page: to, word: controller.word() });
		onLocal(null);
		controller.turn();
	};
	return {
		api: pagesApi(controller, () => startHere() ?? controller.word()),
		turnTo,
		step: (by: 1 | -1) => turnTo(current + by),
		cue: cues.cue,
		onBarCue: cues.onBarCue,
		detach: controller.attach(view),
	};
}
