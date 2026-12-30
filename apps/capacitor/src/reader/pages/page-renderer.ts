import type { SpreadHint } from "./layout/spread-plan";
import type { PageLine, PageLink, PageRect } from "./page-content";
import type { Direction } from "./page-zoom";

/** A page's size in CSS px at scale 1. */
export type PageSize = { width: number; height: number };

/** A page drawn at `scale`; `release` frees its pixels at once instead of waiting for the GC. */
export type DrawnPage = {
	/** A canvas or image of the page, or a box that lays a text page out (fxl-frame.ts). */
	element: HTMLElement;
	scale: number;
	/** No redraw on a new scale: any scale (it lays itself out), or one from `sharpestAt` up (an image at its own size). */
	anyScale?: boolean;
	sharpestAt?: number;
	release(): void;
};

/** Part of a page drawn on its own; `area` is the part its pixels show, as page fractions. */
export type DrawnArea = DrawnPage & { area: PageRect };

/** What a page view draws from, PDF or comic images: pages counted from 0, each measured first. */
export type PageRenderer = {
	readonly pageCount: number;
	/** The file's own reading direction, when it names one: only the default until the reader picks. */
	readonly direction?: Direction;
	/** The page the file names as its cover, when it is not the first. */
	readonly coverIndex?: number;
	/** Pages the file marks as a two-page spread already. */
	readonly doublePages?: ReadonlySet<number>;
	/** Where the file asks each page to sit in a spread, by index. */
	readonly spreadHints?: readonly (SpreadHint | null)[];
	readonly outline?: readonly { title: string; page: number }[];
	readonly isStreamed?: boolean;
	/** Draws it runs at once, up to `MAX_PARALLEL_DRAWS`; one when absent. */
	readonly drawsAtOnce?: number;
	/** The size of `index` once measured, else null. */
	size(index: number): PageSize | null;
	/** A measure still waiting for its read when `signal` aborts rejects with an AbortError and reads nothing. */
	measure(index: number, signal?: AbortSignal): Promise<PageSize>;
	/** No page draws sharper past this scale, as an image past its own size. */
	readonly sharpestAt?: number;
	/** Rejects with an AbortError once `signal` aborts. */
	draw(index: number, scale: number, signal: AbortSignal): Promise<DrawnPage>;
	/** Only `area` of the page at `scale`, too sharp to draw whole; null for a page that lays itself out. */
	drawArea?(
		index: number,
		scale: number,
		area: PageRect,
		signal: AbortSignal,
	): Promise<DrawnArea | null>;
	/** The part of the whole page `size` shows, as its fractions, where a border was trimmed; links and text lines stay on the whole page. */
	cropOf?(index: number): PageRect | null;
	/** The page's text lines (top first) and links; each absent where pages carry none. */
	textLines?(index: number): Promise<PageLine[]>;
	links?(index: number): Promise<PageLink[]>;
	close(): Promise<void>;
};
