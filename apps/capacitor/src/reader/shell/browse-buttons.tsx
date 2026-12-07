import { BookOpen, Undo2 } from "lucide-react";
import type { PositionController } from "../position/types";

export type BrowseButtonsProps = {
	controller: Pick<PositionController, "browseAnchor" | "back" | "readFromHere">;
	/** The name of a place in the unit the view shows: a percent for text, "Page N of M" for pages. */
	placeOf: (word: number) => string;
};

/** Back to the saved place, or read on from the shown one; both through the controller. */
export function BrowseButtons({ controller, placeOf }: BrowseButtonsProps) {
	const saved = placeOf(controller.browseAnchor()?.word ?? 0);
	return (
		<>
			<button
				type="button"
				onClick={() => controller.back()}
				aria-label={`Back to ${saved}, the saved place`}
				data-testid="browse-back"
			>
				<span>
					<Undo2 aria-hidden />
					{saved}
				</span>
			</button>
			<button
				type="button"
				className="reader-browse-strip-primary"
				onClick={() => controller.readFromHere()}
				aria-label="Read here, save this place"
				data-testid="browse-read-from-here"
			>
				<span>
					<BookOpen aria-hidden />
					Read here
				</span>
			</button>
		</>
	);
}
