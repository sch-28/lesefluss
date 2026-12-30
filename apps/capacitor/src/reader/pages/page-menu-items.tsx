import { DropdownMenuItem } from "@lesefluss/ui/dropdown-menu";
import { Bookmark, BookmarkMinus, Pen, Type } from "lucide-react";
import { toast } from "@/components/toast";
import { usePageDrawingContext } from "./marks/page-drawing";
import type { PageMenuSpot } from "./page-menu";

export type PageBookmark = { isOn: boolean; toggle(): void };

/** What a long-pressed page offers. */
export function PageMenuItems({
	spot,
	bookmark,
	onChoose,
}: {
	spot: PageMenuSpot;
	bookmark: PageBookmark | null;
	/** Takes the chosen entry's work, run once the menu has closed. */
	onChoose: (run: () => void) => void;
}) {
	const drawing = usePageDrawingContext();
	const mark = () => {
		bookmark?.toggle();
		// The ribbon shows the reading place's page only, and hides with the bars.
		if (!bookmark?.isOn) toast.success(`Page ${spot.page + 1} bookmarked`);
	};
	return (
		<>
			{bookmark && (
				<DropdownMenuItem onSelect={() => onChoose(mark)}>
					{bookmark.isOn ? <BookmarkMinus /> : <Bookmark />}
					{bookmark.isOn ? "Remove bookmark" : "Bookmark this page"}
				</DropdownMenuItem>
			)}
			{drawing && (
				<>
					<DropdownMenuItem onSelect={() => onChoose(() => drawing.startNote(spot.note))}>
						<Type />
						{spot.note.markId ? "Edit note" : "Add note"}
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onChoose(drawing.start)}>
						<Pen />
						Draw
					</DropdownMenuItem>
				</>
			)}
		</>
	);
}
