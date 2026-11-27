import { perBookChoice } from "./per-book-choice";

/** One page at a time, or every page in one vertical strip (webtoons). */
export type PageLayout = "single" | "scroll";

const layout = perBookChoice<PageLayout>("page-layout", ["single", "scroll"], "single");

export const pageLayoutOf = layout.of;
export const setPageLayout = layout.set;
export const usePageLayout = layout.use;
