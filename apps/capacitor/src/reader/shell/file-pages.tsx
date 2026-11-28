import { useEffect } from "react";
import { useTheme } from "@/contexts/theme-context";
import type { Book } from "@/services/db/schema";
import { usePageFit } from "@/services/page-fit";
import type { SpreadPlan } from "../pages/layout/spread-plan";
import { OPEN_FAILED_WHY } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import { PageStrip } from "../pages/page-strip";
import { PageView } from "../pages/page-view";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { SpreadOptions } from "../pages/use-spreads";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { useBookPages } from "./use-book-pages";
import { usePageLook } from "./use-page-look";
import { useWebtoonOffer } from "./use-webtoon-offer";

type Props = {
	book: Book;
	filePath: string;
	view: PagesView | StripView;
	page: number;
	zoom: PageZoomStore;
	direction: Direction;
	/** The file's own reading direction and contents, once it is open. */
	onHint: (direction: Direction | undefined, outline: PageRenderer["outline"]) => void;
	/** Double page's options; null for one page at a time. */
	spreads: SpreadOptions | null;
	onPlan: (plan: SpreadPlan | null, widthPx: number | null) => void;
};

/** A page book's file on the device: one page at a time, or a strip of all of them to scroll. */
export function FilePages(props: Props) {
	const { book, filePath, view, page, zoom, direction, onHint, spreads, onPlan } = props;
	const { isEinkMode } = useTheme();
	const opened = useBookPages(filePath, book);
	const fit = usePageFit(book.id);
	const look = usePageLook(book);
	const renderer = opened.status === "open" ? opened.renderer : null;
	useEffect(() => onHint(renderer?.direction, renderer?.outline), [renderer, onHint]);
	useWebtoonOffer(book.id, renderer, "mount" in view ? "scroll" : spreads ? "double" : "single");
	if (opened.status === "failed")
		return (
			<p role="alert" className="m-auto p-6 text-center text-muted-foreground text-sm">
				These pages can't be shown. {OPEN_FAILED_WHY[opened.reason]}
			</p>
		);
	if (!renderer) return <div className="flex-1" data-testid="labs-reader-pages" />;
	if ("mount" in view)
		return (
			<PageStrip
				renderer={renderer}
				startPage={page}
				isEink={isEinkMode}
				look={look}
				onMount={view.mount}
				onMiddleTap={() => view.cue("toggle")}
				onStep={view.step}
			/>
		);
	return (
		<PageView
			renderer={renderer}
			index={page}
			onTurn={view.turnTo}
			onMiddleTap={() => view.cue("toggle")}
			onReadAsText={null}
			isEink={isEinkMode}
			look={look}
			zoom={zoom}
			fit={fit}
			direction={direction}
			spreads={spreads}
			onPlan={onPlan}
		/>
	);
}
