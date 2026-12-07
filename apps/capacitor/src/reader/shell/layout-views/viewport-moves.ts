import type { NavigationSink } from "../../layouts/layout";
import type { PageLayout } from "../../layouts/page-layout";
import { scrollScreen } from "../view-moves";

/** The text view's own moves: a screen or page on, the scroll a selection drag at the edge asks for, and its focus. */
export function viewportMoves(
	page: PageLayout | null,
	viewport: HTMLElement | null,
	sink: NavigationSink,
) {
	return {
		step: (to: 1 | -1) => (page ? page.turn(to) : viewport && scrollScreen(viewport, sink, to)),
		stepTowards: (side: 1 | -1) => (page ? page.turnTowards(side) : undefined),
		edgeScroll: page || !viewport ? undefined : (dy: number) => viewport.scrollBy(0, dy),
		hasFocus: () => !!viewport?.contains(viewport.ownerDocument.activeElement),
	};
}
