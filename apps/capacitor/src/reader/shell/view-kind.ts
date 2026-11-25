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
export type ViewKind = TextKind | PagesKind;

/** What the views of a session of kind `K` read: the text renderer, or the page source. */
export type KindParts<K extends ViewKind> = K extends PagesKind
	? { pages: PageSource }
	: { renderer: BookRenderer };

/**
 * Opens what a session's views read. `release` runs as the session ends,
 * `dispose` once its last save landed.
 */
export function openViewKind(kind: ViewKind) {
	if ("pages" in kind) {
		const pages = kind.pages();
		return {
			wordCount: pages.pageCount * POSITIONS_PER_PAGE,
			// A page turn moves a whole page of positions at once, which the skim pace would read as skimming.
			detectSkims: false,
			parts: { pages } as KindParts<ViewKind>,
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
