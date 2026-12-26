import type { PageRotation } from "@lesefluss/core";
import { useTheme } from "@/contexts/theme-context";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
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
import { pageOptionsOf } from "./use-page-options";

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
	textPdf?: Pick<Parameters<typeof PageView>[0], "onReadAsText" | "here" | "text">;
};

/** A page book's or a text PDF's open pages, one at a time or as a strip to scroll, as its view asks. */
export function FileView(props: Props) {
	const { book, renderer, rotation, view, page, zoom, direction, spreads, onPlan, onLink } = props;
	const { isEinkMode } = useTheme();
	const { pageTurnAnimation, pageTurnStyle } = useAppearanceSettings();
	const fit = usePageFit(book.id);
	const pins = props.pins ? { ...props.pins, rotation } : null;
	const isCropped = pageOptionsOf(book).cropMargins === true;
	const shared = {
		renderer,
		isEink: isEinkMode,
		look: usePageLook(book),
		zoom,
		onLink,
		pins,
		onMiddleTap: () => view.cue("toggle"),
		onReadAsText: props.textPdf?.onReadAsText ?? null,
		text: props.textPdf?.text ?? null,
	};
	return "mount" in view ? (
		<PageStrip
			// A turn or a trim changes every page's height; the strip opens again at the shown page.
			key={`${rotation}:${isCropped}`}
			{...shared}
			isCropped={isCropped}
			startPage={page}
			onMount={view.mount}
			onStep={view.step}
			end={props.stripEnd}
			onFit={view.refit}
		/>
	) : (
		<PageView
			{...shared}
			index={page}
			onTurn={view.turnTo}
			onPastEnd={view.isPastEndOffered() ? () => view.step(1) : undefined}
			{...props.textPdf}
			fit={fit}
			direction={direction}
			spreads={spreads}
			onPlan={onPlan}
			turnStyle={pageTurnAnimation ? pageTurnStyle : null}
		/>
	);
}
