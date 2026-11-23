import { BrowseBar } from "@/pages/reader/browse-bar";
import type { PositionController } from "../position/controller";

type Props = {
	browsing: boolean;
	controller: PositionController | undefined;
	words: number;
};

/** The classic reader's browse bar, over the text so it never moves it. */
export function ReaderNav({ browsing, controller, words }: Props) {
	if (!browsing || !controller) return null;
	const anchor = controller.browseAnchor()?.word ?? 0;
	return (
		<BrowseBar
			anchorPct={words > 0 ? (anchor / words) * 100 : 0}
			onBack={() => controller.back()}
			onReadFromHere={() => controller.readFromHere()}
		/>
	);
}
