import { Compass } from "lucide-react";
import { BrowseButtons, type BrowseButtonsProps as Props } from "./browse-buttons";

export const BROWSING_LABEL = "Browsing · not saved";

export function wordPercent(word: number, wordCount: number) {
	return wordCount > 0 ? Math.min(100, (word / wordCount) * 100) : 0;
}

/**
 * The browsing state under the header in Scroll, over the top of the text: showing it moves no
 * line. Only ends browse, through the controller.
 */
export function BrowseStrip(props: Props) {
	return (
		<fieldset
			className="reader-browse-strip"
			aria-label="Browsing, position not saved"
			data-browse-strip
			data-testid="browse-bar"
		>
			<span className="reader-browse-strip-label" aria-hidden>
				<Compass />
				<span className="sm:hidden">Not saved</span>
				<span className="max-sm:hidden">{BROWSING_LABEL}</span>
			</span>
			<BrowseButtons {...props} />
		</fieldset>
	);
}

/**
 * The browsing state in Page view, which the header names as browsing: lies over the bottom bar
 * it holds open, so it covers no line and the page is not laid out again.
 */
export function BrowseBarRow(props: Props) {
	return (
		<fieldset
			className="reader-browse-strip reader-browse-strip--bar"
			aria-label="Browsing, position not saved"
			data-testid="browse-bar"
			// A phone's scrub bar drags from anywhere on it; a press on the row is no drag.
			onPointerDown={(event) => event.stopPropagation()}
		>
			<BrowseButtons {...props} />
		</fieldset>
	);
}
