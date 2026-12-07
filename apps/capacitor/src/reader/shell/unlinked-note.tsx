import { IconButton } from "@lesefluss/ui/icon-button";
import { X } from "lucide-react";
import { dismissUnlinkedNote, useUnlinkedNoteDismissed } from "@/services/reader-view";

/** On a page not linked to the text, says the place in the book stays; dismissed once per book. */
export function UnlinkedNote({ bookId }: { bookId: string }) {
	if (useUnlinkedNoteDismissed(bookId)) return null;
	return (
		<div className="absolute inset-x-0 top-2 z-10 flex justify-center px-4">
			<div
				role="status"
				data-testid="unlinked-note"
				className="flex items-center gap-1 rounded-full bg-background/95 pl-4 text-foreground text-sm shadow-sm ring-1 ring-border"
			>
				<span>Reading here won't move your place in the book.</span>
				<IconButton aria-label="Dismiss" onClick={() => dismissUnlinkedNote(bookId)}>
					<X />
				</IconButton>
			</div>
		</div>
	);
}
