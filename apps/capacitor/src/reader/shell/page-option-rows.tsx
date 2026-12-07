import type { PageDirection } from "@lesefluss/core";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import type { Book } from "@/services/db/schema";
import { type PageLayout, setPageLayout, usePageLayout } from "@/services/page-layout";
import { usePageOptions, useSyncsWithBook } from "./use-page-options";

const LAYOUT_OPTIONS = [
	{ value: "single", label: "Single" },
	{ value: "double", label: "Double" },
	{ value: "scroll", label: "Scroll" },
] as const satisfies readonly { value: PageLayout; label: string }[];

const DIRECTION_OPTIONS = [
	{ value: "ltr", label: "Left to right" },
	{ value: "rtl", label: "Right to left" },
] as const satisfies readonly { value: PageDirection; label: string }[];

/** The Aa popover's "Layout: Single | Double | Scroll" row, kept per book on this device (LESE-263.3). */
export function LayoutRow({ bookId }: { bookId: string }) {
	const layout = usePageLayout(bookId);
	return (
		<div className="flex flex-col gap-2" data-appearance-row="page-layout">
			<span className="text-muted-foreground text-xs">Layout · this book, on this device</span>
			<SegmentedControl<PageLayout>
				aria-label="Page layout"
				value={layout}
				onValueChange={(next) => setPageLayout(bookId, next)}
				options={LAYOUT_OPTIONS}
			/>
			{layout === "double" && (
				<span className="text-muted-foreground text-xs">
					Two pages when the screen is wide enough
				</span>
			)}
		</div>
	);
}

/** "Direction", in More page options: kept with the book; a scroll strip reads top to bottom either way. */
export function DirectionRow({ book }: { book: Book }) {
	const { options, change } = usePageOptions(book);
	const isScroll = usePageLayout(book.id) === "scroll";
	const syncs = useSyncsWithBook();
	return (
		<div className="flex flex-col gap-2" data-appearance-row="direction">
			<span className="text-muted-foreground text-xs">
				Direction · {isScroll ? "for single pages" : syncs ? "syncs with the book" : "this book"}
			</span>
			<SegmentedControl<PageDirection>
				aria-label="Direction"
				value={options.direction}
				onValueChange={(direction) => change({ direction })}
				options={DIRECTION_OPTIONS}
			/>
		</div>
	);
}
