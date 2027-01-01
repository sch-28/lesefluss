import { useEffect, useState } from "react";
import type { AnnotationTab } from "@/pages/reader/annotations-panel";

/** `query`: search opened from the dictionary, for that word. */
export type SheetState = {
	search: boolean;
	annotations: boolean;
	/** The tab the annotations open on; the sheet picks one without it. */
	tab?: AnnotationTab;
	query?: string;
};
export const CLOSED: SheetState = { search: false, annotations: false };

/** Which of the reader's sheets and the appearance popover is open; at most one sheet at a time. */
export function useSheets(hasChapters: boolean, clearSelection?: () => void) {
	const [sheets, setSheets] = useState(CLOSED);
	const [isAppearanceOpen, setAppearanceOpen] = useState(false);
	const isAnyOpen = isAppearanceOpen || Object.values(sheets).some((isOpen) => isOpen === true);
	// The selection bar would float over the sheet, or behind it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: clearing is the same act whichever callback holds it
	useEffect(() => {
		if (isAnyOpen) clearSelection?.();
	}, [isAnyOpen]);
	const open = (sheet: "search" | "appearance" | "annotations", tab?: AnnotationTab) =>
		sheet === "appearance"
			? setAppearanceOpen(true)
			: setSheets({
					...CLOSED,
					[sheet]: true,
					tab: tab ?? (sheet === "annotations" && hasChapters ? "contents" : undefined),
				});
	return {
		sheets,
		setSheets,
		open,
		searchFor: (query: string) => setSheets({ ...CLOSED, search: true, query }),
		appearance: { isOpen: isAppearanceOpen, setOpen: setAppearanceOpen },
		isAnyOpen,
	};
}
