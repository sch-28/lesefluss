import { Button } from "@lesefluss/ui/button";
import { Trash2 } from "lucide-react";
import { useSyncExternalStore } from "react";
import { toast } from "@/components/toast";
import { REMOVAL_UNDO_MS } from "@/services/db/hooks/undoable-removal";
import { randomSessionId } from "@/utils/random-id";
import { markHex } from "../pages/marks/mark-model";
import { shownBounds } from "../pages/marks/mark-shapes";
import { countMarks } from "../pages/marks/mark-words";
import { type PageDrawing, usePageDrawingContext } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";
import { DrawingsToolbar } from "./drawings-toolbar";

/** Deletes the page's drawings and notes at once; Undo brings them back, after a sync too. */
function deletePage(drawing: PageDrawing, page: number) {
	const deleted = drawing.marks.clearPage(page);
	if (!deleted) return;
	const id = `page-cleared-${randomSessionId()}`;
	toast.success(`${countMarks(deleted.marks)} deleted on page ${page + 1}`, {
		id,
		duration: REMOVAL_UNDO_MS,
		countdown: true,
		action: { label: "Undo", onClick: () => void deleted.undo() },
	});
	void deleted.isDeleted.then((isDeleted) => {
		if (!isDeleted) toast.dismiss(id);
	});
}

/** The pages of the book with marks on them, in page order, each with its text notes in full. */
export function PageDrawingsList({
	drawing,
	onJump,
}: {
	drawing: PageDrawing;
	onJump: (page: number) => void;
}) {
	const { marks } = drawing;
	const barOf = (color: string) => (color === "black" ? "var(--foreground)" : markHex(color));
	useSyncExternalStore(marks.subscribe, marks.version);
	const pages = marks.drawnPages(drawing.pageCount);
	return (
		<div className="flex flex-col">
			<DrawingsToolbar drawing={drawing} firstPage={pages[0]} />
			<ul className="m-0 flex list-none flex-col p-0" aria-label="Drawings">
				{pages.map((page) => {
					const onPage = marks.marksOn(page);
					const count = countMarks(onPage);
					const notes = onPage.filter((mark) => mark.kind === "text" && mark.text);
					return (
						<li key={page} className="flex items-start gap-1 border-border border-b pr-2">
							<button
								type="button"
								onClick={() => onJump(page)}
								className="flex min-w-0 flex-1 flex-col gap-1 px-5 py-3 text-left transition-colors hover:bg-muted"
								data-testid="drawings-page"
							>
								<span className="flex items-baseline gap-2 text-sm">
									<span className="font-semibold text-foreground">Page {page + 1}</span>
									<span className="text-muted-foreground text-xs">{count}</span>
								</span>
								{notes.map((note) => (
									<span
										key={note.id}
										className="whitespace-pre-wrap border-l-4 pl-2 text-foreground text-sm leading-snug [overflow-wrap:anywhere]"
										style={{ borderColor: barOf(note.color) }}
									>
										{note.text}
									</span>
								))}
							</button>
							<Button
								variant="ghost"
								size="icon"
								className="mt-1 shrink-0 text-muted-foreground"
								aria-label={`Delete ${count} on page ${page + 1}`}
								title={`Delete ${count}`}
								onClick={() => deletePage(drawing, page)}
								data-testid="drawings-delete"
							>
								<Trash2 aria-hidden />
							</Button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/** How far down the page as shown its topmost drawing starts. */
export async function drawingSpot(drawing: PageDrawing, pages: PageRenderer | null, page: number) {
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
	return drawing
		? drawingsTab(drawing, (page) => {
				void drawingSpot(drawing, pages, page).then((spot) => onJump(page, spot));
			})
		: undefined;
}

/** A sheet's Drawings tab: how many pages it lists, and the list. */
export function drawingsTab(drawing: PageDrawing, onJump: (page: number) => void) {
	return {
		drawnPageCount: drawing.marks.drawnPages(drawing.pageCount).length,
		list: (close: () => void) => (
			<PageDrawingsList
				drawing={drawing}
				onJump={(page) => {
					onJump(page);
					close();
				}}
			/>
		),
	};
}
