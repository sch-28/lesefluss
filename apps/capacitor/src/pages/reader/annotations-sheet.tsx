/**
 * AnnotationsSheet: single bottom drawer that merges the reader navigations:
 * Contents (chapter list), Bookmarks, Highlights, and Glossary. Empty segments
 * hide automatically, so a TXT book without chapters opens straight on
 * Bookmarks, Highlights or Glossary.
 *
 * Snap points keep the iOS-like half-then-full sheet behavior.
 */

import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerHeader,
	DrawerTitle,
	drawerSnapPoints,
} from "@lesefluss/ui/drawer";
import { cn } from "@lesefluss/ui/utils";
import { Compass, PanelRight, X } from "lucide-react";
import type React from "react";
import { useCallback, useState } from "react";
import { useHighlightShareSheet } from "../../components/share-card/highlight-share-sheet";
import { useMediaQuery } from "../../hooks/use-media-query";
import {
	type AnnotationsData,
	AnnotationsPanel,
	type AnnotationTab,
	annotationTabs,
} from "./annotations-panel";

interface AnnotationsSheetProps extends AnnotationsData {
	isOpen: boolean;
	/** The tab it opens on instead of the default one, when the book has it. */
	opensOn?: AnnotationTab;
	onClose: () => void;
	/** Absent in RSVP, which never browses. */
	browse?: { isBrowsing: boolean; onToggle: () => void };
	/** Moves the tabs beside the text; absent where the window has no room for it. */
	onKeepOpen?: (tab: AnnotationTab) => void;
	/** Where focus goes when it closes; the default is the element focused before it opened. */
	onCloseAutoFocus?: (event: Event) => void;
}

const SNAP_POINTS = drawerSnapPoints([0.5, 1]);

const AnnotationsSheet: React.FC<AnnotationsSheetProps> = ({
	isOpen,
	opensOn,
	onClose,
	browse,
	onKeepOpen,
	onCloseAutoFocus,
	...data
}) => {
	const shareSheet = useHighlightShareSheet(isOpen && data.highlights.length > 0);
	const [tab, setTab] = useState<AnnotationTab>(() => annotationTabs(data, null).initialTab);
	const [snap, setSnap] = useState<number | string | null>(SNAP_POINTS[0]);
	const { tabs, initialTab, hasContents, title } = annotationTabs(data, tab);

	// Reset tab and snap when the sheet opens. Adjusted during render rather
	// than in an effect so a child's mount-time request (ContentsList expanding
	// the sheet) isn't overridden by a later passive effect. Intentionally not
	// reactive to data changes mid-open: a user adding a highlight from another
	// path shouldn't yank them off the Glossary tab.
	const [wasOpen, setWasOpen] = useState(isOpen);
	if (isOpen !== wasOpen) {
		setWasOpen(isOpen);
		if (isOpen) {
			const isThere =
				opensOn === "contents" ? hasContents : tabs.some(({ value }) => value === opensOn);
			setTab(opensOn && isThere ? opensOn : initialTab);
			setSnap(SNAP_POINTS[0]);
		}
	}

	const expandSheet = useCallback(() => setSnap(SNAP_POINTS[1]), []);
	const isSidePanel = useMediaQuery("(min-width: 768px)");

	return (
		<>
			<Drawer
				open={isOpen}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
				{...(isSidePanel
					? { direction: "right" as const }
					: { snapPoints: SNAP_POINTS, activeSnapPoint: snap, setActiveSnapPoint: setSnap })}
			>
				<DrawerContent
					aria-describedby={undefined}
					onCloseAutoFocus={onCloseAutoFocus}
					className="h-full md:data-[vaul-drawer-direction=right]:max-w-md"
				>
					<DrawerHeader className="flex-row items-center gap-2 pr-1 pb-2">
						<DrawerTitle className="min-w-0 flex-1">{title}</DrawerTitle>
						{browse && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									browse.onToggle();
									onClose();
								}}
								aria-pressed={browse.isBrowsing}
								data-testid="browse-toggle"
								className={cn("shrink-0", browse.isBrowsing && "text-primary")}
							>
								<Compass />
								Browse
							</Button>
						)}
						{onKeepOpen && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									onClose();
									onKeepOpen(tab);
								}}
								title="Keep open beside the text"
								className="shrink-0"
							>
								<PanelRight />
								Keep open
							</Button>
						)}
						<Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" title="Close">
							<X />
						</Button>
					</DrawerHeader>
					<AnnotationsPanel
						{...data}
						tab={tab}
						onTab={setTab}
						onDone={onClose}
						share={shareSheet}
						obscuredHeight={isSidePanel ? 0 : window.innerHeight * (1 - SNAP_POINTS[0])}
						onNeedsFullHeight={expandSheet}
					/>
				</DrawerContent>
			</Drawer>
			{shareSheet.sheet}
		</>
	);
};

export default AnnotationsSheet;
