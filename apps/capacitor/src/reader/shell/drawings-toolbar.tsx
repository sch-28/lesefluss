import { Button } from "@lesefluss/ui/button";
import { Eye, EyeOff, FilePen } from "lucide-react";
import { getBook } from "@/services/db/queries/books";
import { exportWithDrawingsToasted } from "@/services/export/drawings";
import type { PageDrawing } from "../pages/marks/page-drawing";

async function exportBook(bookId: string) {
	const book = await getBook(bookId).catch(() => undefined);
	if (book) await exportWithDrawingsToasted(book);
}

/** Show/hide for the drawings on the pages, and the export of the book with them drawn in. */
export function DrawingsToolbar({
	drawing,
	firstPage,
}: {
	drawing: PageDrawing;
	firstPage?: number;
}) {
	const { marks, isHidden, toggleHidden } = drawing;
	const bookId = firstPage === undefined ? undefined : marks.marksOn(firstPage)[0]?.bookId;
	return (
		<div className="flex flex-wrap items-center gap-3 border-border border-b px-5 py-2">
			<p className="m-0 flex-1 basis-20 text-muted-foreground text-sm">
				{isHidden ? "Hidden on all your devices" : "Shown on all your devices"}
			</p>
			<div className="flex flex-wrap gap-3">
				<Button
					variant="outline"
					size="sm"
					aria-pressed={isHidden}
					onClick={toggleHidden}
					data-testid="drawings-hide"
				>
					{isHidden ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
					{isHidden ? "Show drawings" : "Hide drawings"}
				</Button>
				{bookId && (
					<Button
						variant="outline"
						size="sm"
						aria-label="Export with drawings"
						onClick={() => void exportBook(bookId)}
						data-testid="drawings-export"
					>
						<FilePen aria-hidden />
						Export
					</Button>
				)}
			</div>
		</div>
	);
}
