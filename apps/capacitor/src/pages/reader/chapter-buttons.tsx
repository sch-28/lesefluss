import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** The reader header's previous and next chapter buttons for a serial book. */
export function ChapterButtons({
	hasPrev,
	hasNext,
	onPrev,
	onNext,
}: {
	hasPrev: boolean;
	hasNext: boolean;
	onPrev: () => void;
	onNext: () => void;
}) {
	return (
		<>
			<IconButton
				onClick={onPrev}
				disabled={!hasPrev}
				aria-label="Previous chapter"
				title="Previous chapter"
			>
				<ChevronLeft />
			</IconButton>
			<IconButton
				onClick={onNext}
				disabled={!hasNext}
				aria-label="Next chapter"
				title="Next chapter"
			>
				<ChevronRight />
			</IconButton>
		</>
	);
}
