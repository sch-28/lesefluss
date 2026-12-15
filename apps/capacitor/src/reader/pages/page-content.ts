/** A line of a page's text, its box as fractions of the page's height; `runs` where the file places its glyphs, on the unturned page. */
export type PageLine = { top: number; bottom: number; text: string; runs?: PageRun[] };

/** A box on a page as fractions of its width and height, from its top left corner. */
export type PageRect = { x: number; y: number; width: number; height: number };
/** `advances`: each character's share of the run's width, where the font's widths are known; even shares otherwise. */
export type PageRun = { text: string; rect: PageRect; advances?: number[] };

/** Where a link on a page leads: a page of the same book, or a web address already checked to be http or https. */
export type PageLinkTarget = { kind: "page"; page: number } | { kind: "web"; url: string };
export type PageLink = { rect: PageRect; target: PageLinkTarget };
