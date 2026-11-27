/** The one spelling of a page's name, for screen readers and labels alike. */
export const pageLabel = (index: number, pageCount: number) => `Page ${index + 1} of ${pageCount}`;

/** The bar's short spelling of the same page. */
export const pageShortLabel = (index: number, pageCount: number) => `${index + 1} / ${pageCount}`;
