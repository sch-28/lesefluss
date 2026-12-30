import type { SpreadPlan } from "../../pages/layout/spread-plan";
import type { PositionController, PositionView } from "../../position/types";
import { barCues } from "../bar-cues";
import { localPage } from "./local-page";
import { type PagePositions, type PagesViewOptions, shownPage } from "./page-positions";
import { pagesApi } from "./pages-api";
import { pastEndPage } from "./past-end";

export type PagesView = ReturnType<typeof attachPagesView>;
/** What the chrome drives: a page view's or a strip's. */
export type PageNav = Omit<PagesView, "setSpreads" | "isPastEndOffered" | "jumpTo"> & {
	/** `spot`: how far down the page, as a fraction, the strip brings into view; a page view shows its whole page. */
	jumpTo(index: number, spot?: number): void;
};

/** The page view's side of the controller: only `turnTo` onto a linked page, the user's turn, reports. */
export function attachPagesView(
	controller: PositionController,
	positions: PagePositions,
	{ onShow, pastEnd, ...keeping }: PagesViewOptions,
) {
	const clamp = (index: number) => Math.min(positions.pageCount - 1, Math.max(0, index));
	let current = 0;
	let spreads: SpreadPlan | null = null;
	const local = localPage(controller, () => current, keeping);
	const past = pastEndPage({ onShow, pastEnd }, positions.pageCount);
	const startHere = () => (local.isOn() ? null : positions.startOf(current));
	const show = (page: number, sought: number | null) => {
		current = page;
		past.show(shownPage(positions, page, sought, controller.kept().word));
	};
	const view: PositionView = {
		sample: () => {
			const start = startHere();
			return start === null ? null : { word: start, offsetPx: 0 };
		},
		offsetOf: (word) => (local.isOn() || positions.pageOf(word) === current ? 0 : null),
		seek({ word }) {
			show(local.seek(word, positions.pageCount) ?? clamp(positions.pageOf(word)), word);
			return null;
		},
		height: () => 1,
	};
	const cues = barCues();
	const turnTo = (index: number): void => {
		const to = clamp(index);
		if (past.takesTurn(index, to, current)) return;
		local.turned(to, positions.startOf(to) === null);
		show(to, null);
		cues.cue("hide");
		if (!local.isOn()) controller.turn();
	};
	// An unlinked page has no word to browse to: the jump browses with the saved word kept, so Back
	// returns and Read here saves no word the reader is not on, only the page beside the saved one.
	const jumpTo = (index: number) => {
		const to = clamp(index);
		if (to === current) return past.close();
		const start = positions.startOf(to);
		if (start !== null) return controller.jump(start);
		if (!controller.jumpAside()) return turnTo(to);
		local.jumped();
		show(to, null);
		cues.cue("hide");
	};
	const detach = controller.attach(view);
	return {
		api: pagesApi(controller, positions, jumpTo, () => startHere() ?? controller.word()),
		turnTo,
		jumpTo,
		...past.nav(() => ({ current, spreads }), turnTo),
		/** Double page's spreads, which a step turns by; null for one page at a time. Saves nothing. */
		setSpreads: (plan: SpreadPlan | null): void => {
			spreads = plan;
		},
		cue: cues.cue,
		onBarCue: cues.onBarCue,
		detach: () => {
			local.stop();
			detach();
		},
	};
}
