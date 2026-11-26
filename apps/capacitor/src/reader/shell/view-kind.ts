import { BookRenderer } from "../book-renderer";
import type { ImageLoader, ImageSize } from "../dom/render-section";
import type { BookModel } from "../model/book-model";
import { type PageSource, POSITIONS_PER_PAGE } from "../pages/page-source";

export type TextKind = {
	model: () => BookModel;
	loadImage: ImageLoader;
	imageSize?: ImageSize;
	releaseImages?: () => void;
};
export type PagesKind = { pages: () => PageSource };
/** A PDF's pages over its text: positions are the book's words; the page view opens the file itself. */
export type PdfPagesKind = { pdfWords: number };
export type ViewKind = TextKind | PagesKind | PdfPagesKind;

/** What the views of a session of kind `K` read: the text renderer, the page source, or nothing. */
export type KindParts<K extends ViewKind> = K extends PagesKind
	? { pages: PageSource }
	: K extends PdfPagesKind
		? Record<never, never>
		: { renderer: BookRenderer };

/**
 * Opens what a session's views read. `release` runs as the session ends,
 * `dispose` once its last save landed.
 */
export function openViewKind(kind: ViewKind) {
	if (!("model" in kind)) {
		const pages = "pages" in kind ? kind.pages() : null;
		return {
			wordCount: pages ? pages.pageCount * POSITIONS_PER_PAGE : (kind as PdfPagesKind).pdfWords,
			// A turn moves a whole page of positions at once, which the skim pace would read as skimming.
			detectSkims: false,
			parts: (pages ? { pages } : {}) as KindParts<ViewKind>,
			release() {},
			dispose() {},
		};
	}
	const { model, loadImage, imageSize, releaseImages } = kind;
	const renderer = new BookRenderer(model(), { loadImage, imageSize });
	return {
		wordCount: renderer.model.wordChars.length,
		detectSkims: true,
		parts: { renderer } as KindParts<ViewKind>,
		release: () => releaseImages?.(),
		dispose: () => renderer.dispose(),
	};
}
