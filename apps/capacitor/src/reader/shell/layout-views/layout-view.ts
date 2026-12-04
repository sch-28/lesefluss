import type { PositionController } from "../../position/types";
import type { PagePositions, PagesViewOptions } from "./page-positions";
import { attachPagesView, type PagesView } from "./pages";
import { attachStripView, type StripView } from "./strip";

/** The layout's view: a strip to scroll, or pages to turn, which alone keep a place beside the word. */
export const attachLayoutView = (
	controller: PositionController,
	positions: PagePositions,
	isScroll: boolean,
	options: PagesViewOptions,
): PagesView | StripView =>
	isScroll
		? attachStripView(controller, positions, options)
		: attachPagesView(controller, positions, options);
