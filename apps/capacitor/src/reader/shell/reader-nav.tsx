import type { ComponentProps } from "react";
import { BrowseBar } from "@/pages/reader/browse-bar";
import type { PositionController } from "../position/controller";
import { ScrubBar } from "./scrub-bar";

type Props = ComponentProps<typeof ScrubBar> & {
	browsing: boolean;
	controller: PositionController | undefined;
};

/**
 * The progress bar and, while browsing, the classic reader's browse bar over its
 * label, so the browse bar neither covers a line of the book nor moves it.
 */
export function ReaderNav({ browsing, controller, ...bar }: Props) {
	const words = bar.model.wordChars.length;
	const anchor = controller?.browseAnchor()?.word ?? 0;
	return (
		<div className="relative">
			<ScrubBar {...bar} />
			{browsing && controller && (
				<BrowseBar
					className="reader-browse-bar--over-label"
					anchorPct={words > 0 ? (anchor / words) * 100 : 0}
					onBack={() => controller.back()}
					onReadFromHere={() => controller.readFromHere()}
				/>
			)}
		</div>
	);
}
