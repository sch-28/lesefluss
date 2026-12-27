import { BookOpen, Undo2 } from "lucide-react";
import type { JumpHistory } from "../position/jump-history";
import type { PositionController } from "../position/types";
import { JumpSteps } from "./jump-steps";

export type BrowseButtonsProps = {
	controller: Pick<PositionController, "browseAnchor" | "back" | "readFromHere"> & JumpHistory;
	/** The name of a place in the unit the view shows: a percent for text, "Page N of M" for pages. */
	placeOf: (word: number) => string;
};

/** Back to the saved place, or read on from the shown one; both through the controller. */
export function BrowseButtons({ controller, placeOf }: BrowseButtonsProps) {
	const saved = placeOf(controller.browseAnchor()?.word ?? 0);
	// "Page N of M": a phone drops the " of M", so "Browsing" keeps its room beside the steps.
	const [place, total] = saved.split(/(?= of )/);
	return (
		<>
			<JumpSteps controller={controller} />
			<button
				type="button"
				className="reader-browse-strip-back"
				onClick={() => controller.back()}
				aria-label={`Back to ${saved}, the saved place`}
				data-testid="browse-back"
				data-long-place={saved.length > 5 || undefined}
			>
				<span>
					<Undo2 aria-hidden />
					<span>
						{place}
						{total && <span className="reader-browse-strip-place-total">{total}</span>}
					</span>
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
