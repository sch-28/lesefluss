import { Button } from "@lesefluss/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@lesefluss/ui/dialog";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { goBack } from "@/components/app-shell/go-back";
import { formatPercent } from "@/utils/format-percent";
import type { PositionController } from "../position/types";
import { BrowseBarRow, BrowseStrip, wordPercent } from "./browse-strip";
import type { BookOutline } from "./outline";

type Controller = Pick<PositionController, "kept" | "browseAnchor" | "back" | "readFromHere">;

/**
 * The browse controls and the leave question. In Scroll the strip goes to the frame's strip slot;
 * in Page view nothing lies over the page: `title` names the state in the header and `barRow` sits
 * on the bottom bar, held open. Leaving the book while browsing asks first (header back and
 * Android back only; a background, swipe-away or kill leaves the saved place as it is).
 * Keeping the saved place needs no write: while browsing the position is the anchor.
 */
export function useBrowseChrome(
	controller: Controller | undefined,
	outline: Pick<BookOutline, "wordCount"> | null | undefined,
	browsing: boolean,
	/** False while RSVP shows, which never browses, or the voice's own bar says where it is. */
	isStripShown: boolean,
	isPaged: boolean,
	/** Names places in pages where the view shows pages; text names them in percent. */
	placeOf?: (word: number) => string,
) {
	const wordCount = outline?.wordCount ?? 0;
	const router = useRouter();
	const [spots, setSpots] = useState<{ browsed: string; saved: string } | null>(null);
	const leave = () => {
		setSpots(null);
		goBack(router, "/tabs/library");
	};
	const percent = placeOf ?? ((word: number) => formatPercent(wordPercent(word, wordCount)));
	const ask = () => {
		const anchor = controller?.browseAnchor();
		if (!controller || !anchor || !browsing) return leave();
		setSpots({ browsed: percent(controller.kept().word), saved: percent(anchor.word) });
	};
	const shown = browsing && isStripShown ? controller : undefined;
	const strip = shown && !isPaged && <BrowseStrip controller={shown} placeOf={percent} />;
	const barRow = shown && isPaged ? <BrowseBarRow controller={shown} placeOf={percent} /> : null;
	const dialog = (
		<Dialog open={spots !== null} onOpenChange={(open) => !open && setSpots(null)}>
			{spots && (
				// Back, Escape or a tap outside closes it and stays in the book.
				<DialogContent
					data-testid="leave-browse-dialog"
					className="max-w-sm sm:max-w-sm"
					showCloseButton={false}
					aria-describedby={undefined}
					// Neither button first: Enter right after it opens must not leave the book.
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						(event.currentTarget as HTMLElement).focus();
					}}
				>
					<DialogTitle>You're browsing</DialogTitle>
					<DialogFooter>
						<Button variant="outline" onClick={leave}>
							Keep {spots.saved}
						</Button>
						<Button
							onClick={() => {
								controller?.readFromHere();
								leave();
							}}
						>
							Save {spots.browsed}
						</Button>
					</DialogFooter>
				</DialogContent>
			)}
		</Dialog>
	);
	return {
		ask,
		barRow,
		title: barRow ? "Browsing · not saved" : undefined,
		chrome: (
			<>
				{strip}
				{dialog}
			</>
		),
	};
}
