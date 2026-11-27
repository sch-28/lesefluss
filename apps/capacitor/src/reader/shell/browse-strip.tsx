import { BookOpen, Compass, Undo2 } from "lucide-react";
import type { PositionController } from "../position/types";

export function wordPercent(word: number, wordCount: number) {
	return wordCount > 0 ? Math.min(100, (word / wordCount) * 100) : 0;
}

/**
 * The browsing state under the header: lies over the top of the text, so showing
 * or hiding it moves no line. Only ends browse, through the controller.
 */
export function BrowseStrip({
	controller,
	placeOf,
}: {
	controller: Pick<PositionController, "browseAnchor" | "back" | "readFromHere">;
	/** The name of a place in the unit the view shows: a percent for text, "Page N of M" for pages. */
	placeOf: (word: number) => string;
}) {
	const saved = placeOf(controller.browseAnchor()?.word ?? 0);
	return (
		<fieldset
			className="reader-browse-strip"
			aria-label="Browsing, position not saved"
			data-browse-strip
			data-testid="browse-bar"
		>
			<span className="reader-browse-strip-label" aria-hidden>
				<Compass />
				Browsing · not saved
			</span>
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
		</fieldset>
	);
}
