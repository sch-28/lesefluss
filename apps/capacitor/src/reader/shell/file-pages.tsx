import type { ReactNode } from "react";
import type { Book } from "@/services/db/schema";
import type { SpreadPlan } from "../pages/layout/spread-plan";
import { OPEN_FAILED_WHY } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { SpreadOptions } from "../pages/use-spreads";
import { FileView } from "./file-view";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { useBookPages } from "./use-book-pages";
import { useShownPages } from "./use-shown-pages";
import { useWebtoonOffer } from "./use-webtoon-offer";

type Props = {
	book: Book;
	filePath: string;
	view: PagesView | StripView;
	page: number;
	zoom: PageZoomStore;
	direction: Direction;
	/** Double page's options; null for one page at a time. */
	spreads: SpreadOptions | null;
	onPlan: (plan: SpreadPlan | null, widthPx: number | null) => void;
	/** The pages as shown, rotated; null until the file is open. */
	onPages: (renderer: PageRenderer | null) => void;
	/** A block after the strip's last page. */
	stripEnd?: ReactNode;
	pins?: Parameters<typeof FileView>[0]["pins"];
};

/** A page book's file on the device: one page at a time, or a strip of all of them to scroll. */
export function FilePages(props: Props) {
	const { book, filePath, view, page, zoom, direction, spreads, onPlan, onPages } = props;
	const opened = useBookPages(filePath, book);
	const file = opened.status === "open" ? opened.renderer : null;
	const { renderer, rotation, onLink, confirm } = useShownPages(file, book, view.jumpTo, onPages);
	useWebtoonOffer(book.id, file, "mount" in view ? "scroll" : spreads ? "double" : "single");
	if (opened.status === "failed")
		return (
			<p role="alert" className="m-auto p-6 text-center text-muted-foreground text-sm">
				These pages can't be shown. {OPEN_FAILED_WHY[opened.reason]}
			</p>
		);
	if (!renderer) return <div className="flex-1" data-testid="labs-reader-pages" />;
	return (
		<>
			<FileView
				book={book}
				renderer={renderer}
				rotation={rotation}
				view={view}
				page={page}
				zoom={zoom}
				direction={direction}
				spreads={spreads}
				onPlan={onPlan}
				onLink={onLink}
				stripEnd={props.stripEnd}
				pins={props.pins}
			/>
			{confirm}
		</>
	);
}
