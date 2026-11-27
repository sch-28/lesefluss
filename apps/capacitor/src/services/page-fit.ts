import { perBookChoice } from "./per-book-choice";

/** Whole page in the view, or as wide as the view allows. */
export type PageFit = "page" | "width";

const fit = perBookChoice<PageFit>("page-fit", ["page", "width"], "page");

export const pageFitOf = fit.of;
export const setPageFit = fit.set;
export const usePageFit = fit.use;
