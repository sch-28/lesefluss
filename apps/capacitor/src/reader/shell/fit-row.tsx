import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { type PageFit, setPageFit, usePageFit } from "@/services/page-fit";

const FIT_OPTIONS = [
	{ value: "page", label: "Page" },
	{ value: "width", label: "Width" },
	{ value: "height", label: "Height" },
	{ value: "original", label: "Original" },
] as const satisfies readonly { value: PageFit; label: string }[];

/** The Aa popover's Fit row in page view, kept per book on this device. */
export function FitRow({ bookId }: { bookId: string }) {
	const fit = usePageFit(bookId);
	return (
		<div className="flex flex-col gap-2" data-appearance-row="fit">
			<span className="text-muted-foreground text-xs">Fit · this book, on this device</span>
			<SegmentedControl<PageFit>
				aria-label="Fit"
				value={fit}
				onValueChange={(next) => setPageFit(bookId, next)}
				options={FIT_OPTIONS}
			/>
		</div>
	);
}
