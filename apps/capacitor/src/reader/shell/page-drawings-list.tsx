import { useSyncExternalStore } from "react";
import { MARK_COLORS } from "../pages/marks/mark-model";
import { shownBounds } from "../pages/marks/mark-shapes";
import { type PageDrawing, usePageDrawingContext } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";
import { DrawingsToolbar } from "./drawings-toolbar";

const countLabel = (count: number) => (count === 1 ? "1 drawing" : `${count} drawings`);

/** The pages of the book with marks on them, in page order, each with its text notes in full. */
export function PageDrawingsList({
	drawing,
	onJump,
}: {
	drawing: PageDrawing;
	onJump: (page: number) => void;
}) {
	const { marks } = drawing;
	useSyncExternalStore(marks.subscribe, marks.version);
	const pages = marks.drawnPages(drawing.pageCount);
	return (
		<div className="flex flex-col">
			<DrawingsToolbar drawing={drawing} firstPage={pages[0]} />
			<ul className="m-0 flex list-none flex-col p-0" aria-label="Drawings">
				{pages.map((page) => {
					const onPage = marks.marksOn(page);
					const notes = onPage.filter((mark) => mark.kind === "text" && mark.text);
					return (
						<li key={page}>
							<button
								type="button"
								onClick={() => onJump(page)}
								className="flex w-full flex-col gap-1 border-border border-b px-5 py-3 text-left transition-colors hover:bg-muted"
								data-testid="drawings-page"
							>
								<span className="flex items-baseline gap-2 text-sm">
									<span className="font-semibold text-foreground">Page {page + 1}</span>
									<span className="text-muted-foreground text-xs">{countLabel(onPage.length)}</span>
								</span>
								{notes.map((note) => (
									<span
										key={note.id}
										className="whitespace-pre-wrap border-l-4 pl-2 text-foreground text-sm leading-snug [overflow-wrap:anywhere]"
										style={{ borderColor: MARK_COLORS[note.color] }}
									>
										{note.text}
									</span>
								))}
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/** How far down the page as shown its topmost drawing starts. */
async function drawingSpot(drawing: PageDrawing, pages: PageRenderer | null, page: number) {
	const tops = drawing.marks.marksOn(page).map((mark) => shownBounds(mark, drawing.rotation).top);
	const top = Math.min(1, ...tops);
	if (!pages?.cropOf) return top;
	// A page's crop is known only once it is measured.
	await pages.measure(page).catch(() => null);
	const crop = pages.cropOf(page);
	return crop ? Math.min(1, Math.max(0, (top - crop.y) / crop.height)) : top;
}

/** The contents sheet's Drawings tab; a jump there brings the page's drawing into view and closes the sheet. */
export function usePageDrawingsTab(
	onJump: (page: number, spot: number) => void,
	pages: PageRenderer | null,
) {
	const drawing = usePageDrawingContext();
	if (!drawing) return undefined;
	return {
		drawnPageCount: drawing.marks.drawnPages(drawing.pageCount).length,
		list: (close: () => void) => (
			<PageDrawingsList
				drawing={drawing}
				onJump={(page) => {
					void drawingSpot(drawing, pages, page).then((spot) => onJump(page, spot));
					close();
				}}
			/>
		),
	};
}
