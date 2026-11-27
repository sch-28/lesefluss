import { perBookChoice } from "./per-book-choice";

/**
 * One page at a time, two side by side where the screen has room (single pages
 * where it has not), or every page in one vertical strip (webtoons).
 */
export type PageLayout = "single" | "double" | "scroll";

const layout = perBookChoice<PageLayout>("page-layout", ["single", "double", "scroll"], "single");

export const pageLayoutOf = layout.of;
export const setPageLayout = layout.set;
export const usePageLayout = layout.use;
