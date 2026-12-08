import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { useId } from "react";
import { type ReaderView, setReaderView } from "@/services/reader-view";

const OPTIONS = [
	{ value: "text", label: "Text" },
	{ value: "pages", label: "Original PDF" },
] as const satisfies readonly { value: ReaderView; label: string }[];

const HINTS: Record<ReaderView, string> = {
	text: "Your font and layout, with RSVP and read aloud",
	pages: "The PDF's own pages, exactly as printed",
};

/** `isOnDevice` undefined while the file is checked: the switch waits, showing the choice. */
export function ReadAsRow({
	bookId,
	view,
	isOnDevice,
}: {
	bookId: string;
	view: ReaderView;
	isOnDevice: boolean | undefined;
}) {
	const hintId = useId();
	const isMissing = isOnDevice === false;
	const shown = isMissing ? "text" : view;
	return (
		<div className="flex flex-col gap-2" data-appearance-row="view">
			<span className="text-muted-foreground text-xs">
				Read as{isMissing ? " · the original PDF is not on this device" : ""}
			</span>
			<SegmentedControl<ReaderView>
				aria-label="Read as"
				aria-describedby={hintId}
				value={shown}
				onValueChange={(next) => setReaderView(bookId, next)}
				options={OPTIONS}
				disabled={isOnDevice !== true}
			/>
			<span id={hintId} className="text-muted-foreground text-xs">
				{HINTS[shown]}
			</span>
		</div>
	);
}
