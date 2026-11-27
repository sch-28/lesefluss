import type { Direction } from "./page-zoom";

/** A page's size in CSS px at scale 1. */
export type PageSize = { width: number; height: number };

/** A page drawn at `scale`; `release` frees its pixels at once instead of waiting for the GC. */
export type DrawnPage = {
	element: HTMLCanvasElement | HTMLImageElement;
	scale: number;
	release(): void;
};

/** A line of a page's text, its box as fractions of the page's height. */
export type PageLine = { top: number; bottom: number; text: string };

/**
 * What a page view draws from: pages counted from 0, each measured before it is
 * drawn. PDF draws to a canvas; comic images (LESE-263.1) fit the same shape.
 */
export type PageRenderer = {
	readonly pageCount: number;
	/** The file's own reading direction, when it names one: only the default until the reader picks. */
	readonly direction?: Direction;
	/** The size of `index` once measured, else null. */
	size(index: number): PageSize | null;
	measure(index: number): Promise<PageSize>;
	/** Rejects with an AbortError once `signal` aborts. */
	draw(index: number, scale: number, signal: AbortSignal): Promise<DrawnPage>;
	/** The page's text lines, top first; absent where pages carry no text. */
	textLines?(index: number): Promise<PageLine[]>;
	close(): Promise<void>;
};
