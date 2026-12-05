import type { PaginationStyle } from "@lesefluss/core";
import { useTheme } from "../contexts/theme-context";
import { readerLayoutFor } from "../hooks/use-appearance-settings";
import { queryHooks } from "./db/hooks";
import { perBookChoice } from "./per-book-choice";

/**
 * One page at a time, two side by side where the screen has room (single pages
 * where it has not), or every page in one vertical strip (webtoons).
 */
export type PageLayout = "single" | "double" | "scroll";

const layout = perBookChoice<PageLayout>("page-layout", ["single", "double", "scroll"], "single", {
	storeEveryChoice: true,
});

/** A page book nobody picked a layout for reads the way text books do: Scroll as a strip, Pages one at a time. */
export const pageLayoutFor = (paginationStyle: PaginationStyle): PageLayout =>
	paginationStyle === "scroll" ? "scroll" : "single";

export const pageLayoutOf = layout.of;
export const setPageLayout = layout.set;

export function usePageLayout(bookId: string): PageLayout {
	const { data: settings } = queryHooks.useSettings();
	const { isEinkMode } = useTheme();
	return layout.use(bookId, pageLayoutFor(readerLayoutFor(settings, isEinkMode).paginationStyle));
}
