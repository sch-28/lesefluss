import type { RefObject } from "react";
import { useElementWidth } from "@/hooks/use-element-width";
import { useRemPx } from "@/hooks/use-rem-px";
import { type HeaderFold, headerRowWidthPx, readerHeaderFold } from "@/pages/reader/header-width";
import { essentialCount, type ReaderAction } from "./action-list";

/** What the header at `ref` has room for, measured in rem so large system text folds it too. */
export function useHeaderFold(
	ref: RefObject<HTMLElement | null>,
	columnPx: number,
	actions: readonly ReaderAction[],
	hasArrows: boolean,
	extraIcons = 0,
): HeaderFold {
	const pinned = actions.filter(({ isPinned }) => isPinned).length;
	return readerHeaderFold({
		widthPx: headerRowWidthPx(useElementWidth(ref), columnPx),
		remPx: useRemPx(ref),
		count: actions.length - pinned,
		essential: essentialCount(actions),
		hasArrows,
		extraIcons,
		hasPinned: pinned > 0,
	});
}
