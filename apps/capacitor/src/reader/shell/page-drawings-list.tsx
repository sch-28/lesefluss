import { Button } from "@lesefluss/ui/button";
import { Eye, EyeOff } from "lucide-react";
import { useSyncExternalStore } from "react";
import { MARK_COLORS } from "../pages/marks/mark-model";
import { type PageDrawing, usePageDrawing } from "../pages/marks/page-drawing";

const countLabel = (count: number) => (count === 1 ? "1 mark" : `${count} marks`);

/** The pages of the book with marks on them, in page order, each with its text notes in full. */
export function PageDrawingsList({
	drawing,
	onJump,
}: {
	drawing: PageDrawing;
	onJump: (page: number) => void;
}) {
	const { marks, isHidden, toggleHidden } = drawing;
	useSyncExternalStore(marks.subscribe, marks.version);
	const pages = marks.drawnPages();
	const label = isHidden ? "Show marks" : "Hide marks";
	return (
		<div className="flex flex-col">
			<div className="flex items-center gap-3 border-border border-b px-5 py-2">
				<p className="m-0 min-w-0 flex-1 text-muted-foreground text-sm">
					{isHidden ? "Marks are hidden on the pages" : "Marks are shown on the pages"}
				</p>
				<Button
					variant="outline"
					size="sm"
					aria-pressed={isHidden}
					onClick={toggleHidden}
					data-testid="drawings-hide"
				>
					{isHidden ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
					{label}
				</Button>
			</div>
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

/** The contents sheet's Drawings tab; a jump there closes the sheet. */
export function usePageDrawingsTab(onJump: (page: number) => void) {
	const drawing = usePageDrawing();
	if (!drawing) return undefined;
	return {
		pageCount: drawing.marks.drawnPages().length,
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
