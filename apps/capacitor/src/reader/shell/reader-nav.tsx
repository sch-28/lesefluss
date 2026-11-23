import type { ComponentProps } from "react";
import { BrowseBar } from "@/pages/reader/browse-bar";
import { isProgressCollapsed } from "@/pages/reader/progress-collapse";
import type { PositionController } from "../position/controller";
import { ScrubBar } from "./scrub-bar";
import { useBarShown } from "./use-bar-shown";
import type { LayoutView } from "./use-layout-view";

type Props = Omit<ComponentProps<typeof ScrubBar>, "isResting" | "onShow"> & {
	browsing: boolean;
	controller: PositionController | undefined;
	view: LayoutView | null;
	isSpread: boolean;
};

/**
 * The progress bar and, while browsing, the classic reader's browse bar over its
 * label, so the browse bar neither covers a line of the book nor moves it.
 */
export function ReaderNav({ browsing, controller, view, isSpread, ...bar }: Props) {
	const [isShown, setShown] = useBarShown(view);
	const isResting = isProgressCollapsed({ isShown, isRsvp: !!bar.rsvp, isSpread });
	const words = bar.model.wordChars.length;
	const anchor = controller?.browseAnchor()?.word ?? 0;
	return (
		<div className="relative">
			<ScrubBar {...bar} isResting={isResting} onShow={() => setShown(true)} />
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
