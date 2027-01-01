import { useState } from "react";
import type { AnnotationTab } from "@/pages/reader/annotations-panel";
import type { PositionController } from "../position/types";
import { type PaneChange, setPanePrefs, useReaderPane } from "./reader-pane-prefs";
import type { useSheets } from "./use-sheets";

/** The side pane's state and every way to change it. `open` opens a sheet, or toggles the pane where Contents is docked. */
export function usePaneControls(
	controller: PositionController | undefined,
	openSheet: ReturnType<typeof useSheets>["open"],
) {
	const pane = useReaderPane();
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	// A scroll still settling is saved before the new width rewraps the text under it: the
	// settle would else read a word that only the reflow brought to the top.
	const change = (next: PaneChange) => {
		void controller?.flush();
		setPanePrefs(next);
	};
	const keepOpen = (tab: AnnotationTab | null) => change({ isPinned: true, isOpen: true, tab });
	const unpin = () => {
		change({ isPinned: false, isOpen: false });
		openSheet("annotations");
	};
	// A wanted tab shows the pane; Contents alone toggles it.
	const open: typeof openSheet = (sheet, tab) => {
		if (sheet !== "annotations" || !pane.isDocked) openSheet(sheet, tab);
		else change(tab ? { isOpen: true, tab } : { isOpen: !pane.isOpen });
	};
	return {
		...pane,
		/** Its room in the frame; null while it is not shown. */
		slot,
		setSlot,
		open,
		keepOpen,
		unpin,
		togglePin: () => (pane.isDocked ? unpin() : keepOpen(null)),
		setTab: (tab: AnnotationTab) => setPanePrefs({ tab }),
		resize: (width: number) => change({ width }),
		close: () => change({ isOpen: false }),
	};
}

export type PaneControls = ReturnType<typeof usePaneControls>;
