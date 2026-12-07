import { perBookChoice } from "./per-book-choice";

/** Whole page in the view, as wide or as tall as the view allows, or at the page's own size. */
export type PageFit = "page" | "width" | "height" | "original";

const fit = perBookChoice<PageFit>("page-fit", ["page", "width", "height", "original"], "page");

export const pageFitOf = fit.of;
export const setPageFit = fit.set;
export const usePageFit = fit.use;
