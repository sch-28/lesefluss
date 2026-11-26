import type { PageLayout } from "../../layouts/page-layout";
import type { PositionView } from "../../position/controller";
import type { ViewMoves } from "../view-moves";

/** Moves the sink never hears save nothing, but what sits on the words (the selection) must still follow them. */
export function quietMoves(moves: ViewMoves) {
	return {
		/** A jump or an adopted position moves page layout with no scroll end. */
		ofView: (view: PositionView): PositionView => ({
			...view,
			seek(kept) {
				const target = view.seek(kept);
				moves.notify();
				return target;
			},
		}),
		edgeTurn: (page: PageLayout) => (direction: 1 | -1) => {
			const turned = page.turn(direction, true);
			if (turned) moves.notify();
			return turned;
		},
	};
}
