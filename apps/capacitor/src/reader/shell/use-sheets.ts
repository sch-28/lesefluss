import { useState } from "react";

/** `query`: search opened from the dictionary, for that word. */
export type SheetState = {
	search: boolean;
	annotations: boolean;
	onContents: boolean;
	query?: string;
};
export const CLOSED: SheetState = { search: false, annotations: false, onContents: false };

/** Which of the reader's sheets and the appearance popover is open; at most one sheet at a time. */
export function useSheets(hasChapters: boolean) {
	const [sheets, setSheets] = useState(CLOSED);
	const [isAppearanceOpen, setAppearanceOpen] = useState(false);
	const open = (sheet: "search" | "appearance" | "annotations") =>
		sheet === "appearance"
			? setAppearanceOpen(true)
			: setSheets({
					...CLOSED,
					[sheet]: true,
					onContents: sheet === "annotations" && hasChapters,
				});
	return {
		sheets,
		setSheets,
		open,
		searchFor: (query: string) => setSheets({ ...CLOSED, search: true, query }),
		appearance: { isOpen: isAppearanceOpen, setOpen: setAppearanceOpen },
		isAnyOpen: isAppearanceOpen || Object.values(sheets).some((isOpen) => isOpen === true),
	};
}
