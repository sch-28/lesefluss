import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { MarksStore } from "../pages/marks/marks-store";
import type { PageNav } from "./layout-views/pages";

export type DrawTurns = Pick<PageNav, "step" | "turnTo"> & { isFirst: boolean; isLast: boolean };

/**
 * The turns a reader asks for while drawing in Page view. They stop at the last page, where a
 * plain turn opens the end page, and wait for a stroke under way; a note is kept and a picked
 * drawing let go, as neither is on the page turned to.
 */
export function drawTurns(
	view: PageNav,
	marks: Pick<MarksStore, "live" | "closeNote" | "pick">,
	shown: readonly number[],
	pageCount: number,
): DrawTurns {
	const isFirst = shown[0] === 0;
	const isLast = shown.at(-1) === pageCount - 1;
	const leave = (turn: () => void) => {
		if (marks.live()) return;
		marks.closeNote();
		marks.pick(null);
		turn();
	};
	return {
		isFirst,
		isLast,
		step(by) {
			if (by < 0 ? !isFirst : !isLast) leave(() => view.step(by));
		},
		turnTo: (index) => leave(() => view.turnTo(index)),
	};
}

/** Previous and next page among the drawing tools; the arrows point the way the pages go. */
export function DrawTurnButton({
	turns,
	by,
	isRtl,
}: {
	turns: DrawTurns;
	by: 1 | -1;
	isRtl: boolean;
}) {
	const label = by < 0 ? "Previous page" : "Next page";
	const Icon = by < 0 !== isRtl ? ChevronLeft : ChevronRight;
	return (
		<IconButton
			aria-label={label}
			title={label}
			disabled={by < 0 ? turns.isFirst : turns.isLast}
			onClick={() => turns.step(by)}
			data-testid={by < 0 ? "draw-prev-page" : "draw-next-page"}
		>
			<Icon aria-hidden />
		</IconButton>
	);
}
