import type { PageRotation } from "@lesefluss/core";
import { useTheme } from "@/contexts/theme-context";
import type { Book } from "@/services/db/schema";
import { usePageFit } from "@/services/page-fit";
import type { SpreadPlan } from "../pages/layout/spread-plan";
import type { PageLinkTarget } from "../pages/page-content";
import type { PinLayerInput } from "../pages/page-pins";
import type { PageRenderer } from "../pages/page-renderer";
import { PageStrip } from "../pages/page-strip";
import { PageView } from "../pages/page-view";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { SpreadOptions } from "../pages/use-spreads";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { usePageLook } from "./use-page-look";

type Props = {
	book: Book;
	renderer: PageRenderer;
	rotation: PageRotation;
	view: PagesView | StripView;
	page: number;
	zoom: PageZoomStore;
	direction: Direction;
	spreads: SpreadOptions | null;
	onPlan: (plan: SpreadPlan | null, widthPx: number | null) => void;
	onLink?: (target: PageLinkTarget) => void;
	stripEnd?: Parameters<typeof PageStrip>[0]["end"];
	pins?: Omit<PinLayerInput, "rotation"> | null;
};

/** A page book's open pages, one at a time or as a strip to scroll, as its view asks. */
export function FileView(props: Props) {
	const { book, renderer, rotation, view, page, zoom, direction, spreads, onPlan, onLink } = props;
	const { isEinkMode } = useTheme();
	const fit = usePageFit(book.id);
	const look = usePageLook(book);
	const pins = props.pins ? { ...props.pins, rotation } : null;
	return "mount" in view ? (
		<PageStrip
			// A turn changes every page's height; the strip opens again at the shown page.
			key={rotation}
			renderer={renderer}
			startPage={page}
			isEink={isEinkMode}
			look={look}
			onMount={view.mount}
			onMiddleTap={() => view.cue("toggle")}
			onStep={view.step}
			onLink={onLink}
			pins={pins}
			end={props.stripEnd}
		/>
	) : (
		<PageView
			renderer={renderer}
			index={page}
			onTurn={view.turnTo}
			onPastEnd={view.isPastEndOffered() ? () => view.step(1) : undefined}
			onMiddleTap={() => view.cue("toggle")}
			onReadAsText={null}
			isEink={isEinkMode}
			look={look}
			zoom={zoom}
			fit={fit}
			direction={direction}
			spreads={spreads}
			onPlan={onPlan}
			onLink={onLink}
			pins={pins}
		/>
	);
}
