import { DropdownMenu, DropdownMenuContent, PAGE_GUTTER } from "@lesefluss/ui/dropdown-menu";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { type Anchor, AnchorPoint, anchorPlacement } from "@/components/action-sheet";
import type { NoteEditor } from "./marks/marks-store";
import { type PageBookmark, PageMenuItems } from "./page-menu-items";
import type { Point } from "./page-zoom";

export type PageMenuSpot = {
	page: number;
	/** Where the press was, in client px. */
	at: Point;
	/** The note a press there writes: a new one, or the kept note it is on. */
	note: NoteEditor;
};

const inGutters = (px: number, size: number) =>
	Math.min(Math.max(px, PAGE_GUTTER), size - PAGE_GUTTER);

/** Radix lets the content leave its gutter to stay on an anchor that lies in it. */
const anchorAt = (at: Point): Anchor => ({
	x: inGutters(at.x, window.innerWidth),
	y: inGutters(at.y, window.innerHeight),
	width: 0,
	height: 0,
});

const PageMenuContext = createContext<((spot: PageMenuSpot) => void) | null>(null);

/** Opens the page's menu at a spot; null where the pages have none. */
export const useOpenPageMenu = () => useContext(PageMenuContext);

/**
 * The menu of a long press or a right click on the pages inside. It is a sibling of the pages:
 * React bubbles a portalled menu's events to its parents, and the pages would take them as taps.
 */
export function PageMenuHost({
	bookmarkOf,
	children,
}: {
	/** A page's bookmark; null for a page that can hold none. */
	bookmarkOf: (page: number) => PageBookmark | null;
	children: ReactNode;
}) {
	const [spot, setSpot] = useState<PageMenuSpot | null>(null);
	const [isOpen, setOpen] = useState(false);
	const [opened, setOpened] = useState(0);
	const chosen = useRef<(() => void) | null>(null);
	const focused = useRef<Element | null>(null);
	const open = useCallback((next: PageMenuSpot) => {
		chosen.current = null;
		focused.current = document.activeElement;
		setSpot(next);
		setOpened((n) => n + 1);
		setOpen(true);
	}, []);
	return (
		<PageMenuContext.Provider value={open}>
			{children}
			{spot && (
				<DropdownMenu key={opened} open={isOpen} onOpenChange={setOpen}>
					<AnchorPoint anchor={anchorAt(spot.at)} />
					<DropdownMenuContent
						aria-label={`Page ${spot.page + 1}`}
						aria-labelledby={undefined}
						className="w-auto max-w-[calc(100vw-2rem)]"
						data-testid="page-menu"
						{...anchorPlacement(anchorAt(spot.at))}
						// A choice runs once the menu gave the focus up, or it would take it back from the new note.
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							const run = chosen.current;
							chosen.current = null;
							if (run) run();
							else if (focused.current instanceof HTMLElement)
								focused.current.focus({ preventScroll: true });
						}}
					>
						<PageMenuItems
							spot={spot}
							bookmark={bookmarkOf(spot.page)}
							onChoose={(run) => {
								chosen.current = run;
							}}
						/>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</PageMenuContext.Provider>
	);
}
