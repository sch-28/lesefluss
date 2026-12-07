import { type RenderOptions, renderSection } from "./dom/render-section";
import { isOwnImageUrl } from "./dom/safe-values";
import { SectionTextMap } from "./dom/word-ranges";
import type { BookModel } from "./model/book-model";

export const MAX_KEPT_SECTIONS = 4;

interface RenderedSection {
	el: HTMLElement;
	textMap: SectionTextMap;
}

/**
 * Owns one book's rendered DOM. React only lends it a container: `attach`
 * moves the renderer's own root in, so a remount reattaches the same nodes
 * instead of rendering again.
 */
export class BookRenderer {
	readonly root: HTMLElement;
	private readonly rendered = new Map<number, RenderedSection>();
	private current: number | null = null;
	/** How many sections were built from scratch; a reattach adds none. */
	renderCount = 0;

	constructor(
		readonly model: BookModel,
		private readonly options: RenderOptions = {},
		private readonly doc: Document = document,
	) {
		this.root = doc.createElement("div");
		this.root.className = "lf-reader";
	}

	attach(container: HTMLElement | null): void {
		if (container && this.root.parentNode !== container) container.append(this.root);
	}

	detach(container: HTMLElement): void {
		if (this.root.parentNode === container) this.root.remove();
	}

	get sectionIndex(): number | null {
		return this.current;
	}

	/**
	 * A section's element and text map, built on first use. A layout may place
	 * several at once; only the most recently used few stay built, and never
	 * one that is in the DOM.
	 */
	section(index: number): RenderedSection {
		const section = this.model.sections[index];
		if (!section) throw new RangeError(`No section ${index}`);
		let entry = this.rendered.get(index);
		if (entry) {
			this.rendered.delete(index);
		} else {
			const el = renderSection(this.model, section, this.options, this.doc);
			entry = { el, textMap: new SectionTextMap(this.model, section, el) };
			this.renderCount++;
		}
		this.rendered.set(index, entry);
		this.evict();
		return entry;
	}

	/** Shows one section alone in the root. */
	show(index: number): RenderedSection {
		const entry = this.section(index);
		if (this.current !== index) {
			this.root.replaceChildren(entry.el);
			this.current = index;
		}
		return entry;
	}

	/** Asks again for the images of these keys that found no row when their section rendered, e.g. rows a repair wrote since. */
	reloadImages(keys: readonly string[]): void {
		const { loadImage } = this.options;
		if (!loadImage) return;
		const wanted = new Set(keys);
		for (const { el } of this.rendered.values()) {
			for (const img of el.querySelectorAll<HTMLImageElement>("img.lf-image[data-image]")) {
				const key = img.dataset.image;
				if (img.getAttribute("src") || !key || !wanted.has(key)) continue;
				void loadImage(key)
					.catch(() => null)
					.then((url) => {
						if (url && isOwnImageUrl(url)) img.src = url;
					});
			}
		}
	}

	private evict(): void {
		for (const [index, entry] of this.rendered) {
			if (this.rendered.size <= MAX_KEPT_SECTIONS) return;
			if (index !== this.current && !entry.el.isConnected) this.rendered.delete(index);
		}
	}

	dispose(): void {
		this.root.remove();
		this.root.replaceChildren();
		this.rendered.clear();
		this.current = null;
	}
}
