import { useCallback, useEffect, useMemo, useState } from "react";
import type { Book } from "@/services/db/schema";
import { useIsPageLayoutKnown, usePageLayout } from "@/services/page-layout";
import type { SpreadPlan } from "../pages/layout/spread-plan";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { pageOptionsOf } from "./use-page-options";

type ShownPlan = { plan: SpreadPlan | null; widthPx: number | null };

/**
 * The book's layout on this device and, in Double, the spreads its page view planned: the view
 * steps by them and the chrome shows the spread around `page`.
 */
export function usePageSpreads(
	book: Book,
	view: PagesView | StripView | null,
	page: number | null,
) {
	const layout = usePageLayout(book.id);
	const isScroll = layout === "scroll";
	const { coverAlone, offset } = pageOptionsOf(book);
	const spreads = useMemo(
		() => (layout === "double" ? { coverAlone, offset: offset ?? false } : null),
		[layout, coverAlone, offset],
	);
	const [shownPlan, setShownPlan] = useState<ShownPlan>();
	const plan = shownPlan?.plan ?? null;
	const onPlan = useCallback(
		(next: SpreadPlan | null, widthPx: number | null) => setShownPlan({ plan: next, widthPx }),
		[],
	);
	useEffect(() => {
		if (view && "setSpreads" in view) view.setSpreads(spreads ? plan : null);
	}, [view, plan, spreads]);
	return {
		isScroll,
		isLayoutKnown: useIsPageLayoutKnown(),
		spreads,
		onPlan,
		spread: spreads && plan && page !== null ? plan.spreadOf(page) : null,
		spreadWidthPx: spreads && plan && !isScroll ? (shownPlan?.widthPx ?? null) : null,
	};
}
