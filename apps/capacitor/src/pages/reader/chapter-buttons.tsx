import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronLeft, ChevronRight } from "lucide-react";

export type ChapterNav = {
	hasPrev: boolean;
	hasNext: boolean;
	onPrev: () => void;
	onNext: () => void;
};

/** The reader header's previous and next chapter buttons for a serial book. */
export function ChapterButtons({ hasPrev, hasNext, onPrev, onNext }: ChapterNav) {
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
