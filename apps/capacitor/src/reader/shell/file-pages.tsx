import { Button } from "@lesefluss/ui/button";
import { type ReactNode, useEffect } from "react";
import type { Book } from "@/services/db/schema";
import type { SpreadPlan } from "../pages/layout/spread-plan";
import { OPEN_FAILED_WHY, openRetries } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { PagesFile } from "../pages/pages-file";
import type { SpreadOptions } from "../pages/use-spreads";
import { FileView } from "./file-view";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { OpeningPages } from "./pages-status";
import { useBookPages } from "./use-book-pages";
import { useShownPages } from "./use-shown-pages";
import { useWebtoonOffer } from "./use-webtoon-offer";

type Props = {
	book: Book;
	file: PagesFile;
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

/** A page book's file, kept or streamed: one page at a time, or a strip of all of them to scroll. */
export function FilePages(props: Props) {
	const { book, file, view, page, zoom, direction, spreads, onPlan, onPages } = props;
	const opened = useBookPages(file, book);
	useEffect(() => {
		if (opened.status === "open") file.matched?.();
	}, [opened.status, file]);
	const pages = opened.status === "open" ? opened.renderer : null;
	const { renderer, rotation, onLink, confirm } = useShownPages(pages, book, view.jumpTo, onPages);
	useWebtoonOffer(book.id, pages, "mount" in view ? "scroll" : spreads ? "double" : "single");
	if (opened.status === "failed")
		return (
			<div className="m-auto flex flex-col items-center gap-3 p-6 text-center">
				<p role="alert" className="m-0 text-muted-foreground text-sm">
					These pages can't be shown. {OPEN_FAILED_WHY[opened.reason]}
				</p>
				{openRetries(opened.reason) && file.retry && (
					<Button variant="secondary" size="sm" onClick={file.retry}>
						Try again
					</Button>
				)}
			</div>
		);
	if (!renderer) return <OpeningPages />;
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
