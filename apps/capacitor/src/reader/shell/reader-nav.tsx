import type { ComponentProps } from "react";
import { BrowseBar } from "@/pages/reader/browse-bar";
import type { PositionController } from "../position/controller";
import { ScrubBar } from "./scrub-bar";
import { useBarShown } from "./use-bar-shown";
import type { LayoutView } from "./use-layout-view";

type Props = Omit<ComponentProps<typeof ScrubBar>, "isResting" | "onShow"> & {
	browsing: boolean;
	controller: PositionController | undefined;
	view: Pick<LayoutView, "onBarCue"> | null;
	/** False where the bar lies in the flow (RSVP, a spread, search hits): a resting bar there would reflow the text. */
	canRest: boolean;
};

/**
 * The progress bar and, while browsing, the classic reader's browse bar: over the
 * shown bar's label, so it covers no line, or above the resting line.
 */
export function ReaderNav({ browsing, controller, view, canRest, ...bar }: Props) {
	const [isShown, setShown] = useBarShown(view);
	const isResting = canRest && !isShown;
	const words = bar.outline.wordCount;
	const anchor = controller?.browseAnchor()?.word ?? 0;
	return (
		<div className="relative">
			<ScrubBar {...bar} isResting={isResting} onShow={() => setShown(true)} />
			{browsing && controller && (
				<BrowseBar
					className={isResting ? undefined : "reader-browse-bar--over-label"}
					anchorPct={words > 0 ? (anchor / words) * 100 : 0}
					onBack={() => controller.back()}
					onReadFromHere={() => controller.readFromHere()}
				/>
			)}
		</div>
	);
}
