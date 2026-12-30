import { DropdownMenu, DropdownMenuContent, PAGE_GUTTER } from "@lesefluss/ui/dropdown-menu";
import { createContext, type ReactNode, useContext, useMemo, useRef, useState } from "react";
import { type Anchor, AnchorPoint, anchorPlacement } from "@/components/action-sheet";
import type { NoteEditor } from "./marks/marks-store";
import { type PageBookmark, PageMenuItems } from "./page-menu-items";
import type { Point } from "./page-zoom";

export type PageMenuSpot = {
	page: number;
	/** Where the press was, in client px. */
	at: Point;
	/** The same spot on the page, in fractions of the whole page as shown. */
	onPage: Point;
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

type PageMenu = {
	/** Opens the menu at a spot; one already open moves there. */
	open(spot: PageMenuSpot): void;
	close(): void;
	isOpen(): boolean;
};

const PageMenuContext = createContext<PageMenu | null>(null);
/** Apart from the menu, so that opening it renders only the marks again and no pages. */
const OpenSpotContext = createContext<PageMenuSpot | null>(null);

/** The pages' menu; null where the pages have none. */
export const usePageMenu = () => useContext(PageMenuContext);

/** Where the open menu's press was on page `index`. */
export function PageMenuMark({ index }: { index: number }) {
	const spot = useContext(OpenSpotContext);
	if (spot?.page !== index) return null;
	return (
		<span
			aria-hidden
			className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-primary/20 shadow-md outline-2 outline-background"
			style={{ left: `${spot.onPage.x * 100}%`, top: `${spot.onPage.y * 100}%` }}
			data-testid="page-menu-mark"
		/>
	);
}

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
	const latest = useRef({ isOpen, opened });
	latest.current = { isOpen, opened };
	const menu = useMemo<PageMenu>(
		() => ({
			open(next) {
				chosen.current = null;
				// Still set while an earlier menu holds the focus: a moved menu gives it back to the same element.
				focused.current ??= document.activeElement;
				setSpot(next);
				setOpened((n) => n + 1);
				setOpen(true);
			},
			close: () => setOpen(false),
			isOpen: () => latest.current.isOpen,
		}),
		[],
	);
	return (
		<PageMenuContext.Provider value={menu}>
			<OpenSpotContext.Provider value={isOpen ? spot : null}>{children}</OpenSpotContext.Provider>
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
							if (opened !== latest.current.opened) return;
							const run = chosen.current;
							const before = focused.current;
							chosen.current = null;
							focused.current = null;
							if (run) run();
							else if (before instanceof HTMLElement) before.focus({ preventScroll: true });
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
