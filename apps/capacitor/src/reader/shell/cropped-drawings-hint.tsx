import { Button } from "@lesefluss/ui/button";
import { IconButton } from "@lesefluss/ui/icon-button";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Book } from "@/services/db/schema";
import { isCroppedAway } from "../pages/marks/cropped-away";
import type { PageDrawing } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";
import { usePageOptions } from "./use-page-options";

/** Whether `Crop margins` cuts off a drawing on one of the `shown` pages. */
function useHasCroppedDrawings(
	drawing: PageDrawing,
	pages: PageRenderer | null,
	shown: readonly number[],
): boolean {
	// A page's crop is known only once it is measured.
	const [, setMeasured] = useState(0);
	const key = shown.join();
	useEffect(() => {
		if (!pages?.cropOf) return;
		const control = new AbortController();
		for (const index of key.split(",").map(Number))
			pages.measure(index, control.signal).then(
				() => {
					if (!control.signal.aborted) setMeasured((count) => count + 1);
				},
				() => {},
			);
		return () => control.abort();
	}, [pages, key]);
	if (drawing.isHidden) return false;
	return shown.some((index) => {
		const crop = pages?.cropOf?.(index);
		return (
			!!crop &&
			drawing.marks.marksOn(index).some((mark) => isCroppedAway(mark, drawing.rotation, crop))
		);
	});
}

/** Says that `Crop margins` cuts off drawings on the shown pages, until it is put away for this sitting. */
export function CroppedDrawingsHint({
	book,
	drawing,
	pages,
	shown,
}: {
	book: Book;
	drawing: PageDrawing;
	/** The pages as shown. */
	pages: PageRenderer | null;
	shown: readonly number[];
}) {
	const { change } = usePageOptions(book);
	const [isClosed, setClosed] = useState(false);
	const hasCropped = useHasCroppedDrawings(drawing, pages, shown);
	if (isClosed || !hasCropped) return null;
	return (
		<div
			role="status"
			className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-border bg-background py-2 pr-2 pl-4 shadow-md"
			data-testid="cropped-drawings-hint"
		>
			<p className="m-0 min-w-0 flex-1 text-foreground text-sm">
				Cropped margins hide drawings here
			</p>
			<Button variant="outline" size="sm" onClick={() => change({ cropMargins: false })}>
				Show margins
			</Button>
			<IconButton aria-label="Close" title="Close" onClick={() => setClosed(true)}>
				<X aria-hidden />
			</IconButton>
		</div>
	);
}
