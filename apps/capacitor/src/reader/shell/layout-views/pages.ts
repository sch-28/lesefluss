import type { SpreadPlan } from "../../pages/layout/spread-plan";
import type { PositionController, PositionView } from "../../position/types";
import { barCues } from "../bar-cues";
import { type PagePositions, type PagesViewOptions, shownPage } from "./page-positions";
import { pagesApi } from "./pages-api";

export type PagesView = ReturnType<typeof attachPagesView>;
/** What the chrome drives: a page view's or a strip's. */
export type PageNav = Omit<PagesView, "setSpreads">;

/** The page view's side of the controller: only `turnTo` onto a linked page, the user's turn, reports. */
export function attachPagesView(
	controller: PositionController,
	positions: PagePositions,
	{ onShow, onLocal = () => {}, resumeAt = null }: PagesViewOptions,
) {
	const clamp = (index: number) => Math.min(positions.pageCount - 1, Math.max(0, index));
	let current = 0;
	let isLocal = false;
	let resume = resumeAt;
	let spreads: SpreadPlan | null = null;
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
	const turnTo = (index: number): void => {
		const to = clamp(index);
		if (to === current) return;
		isLocal = positions.startOf(to) === null;
		show(to, null);
		cues.cue("hide");
		if (isLocal) return void onLocal({ page: to, word: controller.word() });
		onLocal(null);
		controller.turn();
	};
	// An unlinked page has no word to browse to: it is shown as a turn onto it is, beside the saved
	// word, so Read here can never save a browsed word the reader is not on.
	const jumpTo = (index: number) => {
		const to = clamp(index);
		if (to === current) return;
		const start = positions.startOf(to);
		if (start !== null) return controller.jump(start);
		if (controller.browseAnchor()) controller.back();
		turnTo(to);
	};
	return {
		api: pagesApi(controller, positions, jumpTo, () => startHere() ?? controller.word()),
		turnTo,
		jumpTo,
		step: (by: 1 | -1): void => turnTo(spreads ? spreads.step(current, by) : current + by),
		/** Double page's spreads, which a step turns by; null for one page at a time. Saves nothing. */
		setSpreads: (plan: SpreadPlan | null): void => {
			spreads = plan;
		},
		cue: cues.cue,
		onBarCue: cues.onBarCue,
		detach: controller.attach(view),
	};
}
