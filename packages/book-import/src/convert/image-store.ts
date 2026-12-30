import type { Block, BookMarkup } from "@lesefluss/core";
import type { ImportImage, PrepareImage } from "../types";
import {
	type ImageDimensions,
	type ImageLimits,
	MAX_DECODE_PIXELS,
	MAX_IMAGE_BYTES,
	MAX_IMAGE_BYTES_PER_BOOK,
	MAX_IMAGES_PER_BOOK,
	sniffImageDimensions,
	sniffImageType,
} from "../utils/image-analysis";

/** Where a book's images are read from, by the key its markup names them with. */
export interface ImageSource {
	/** The size the file declares before anything is read or inflated; null when it declares none. */
	declaredSize(key: string): number | null;
	getBlob(key: string): Promise<Blob | null>;
}

/**
 * Loads each distinct body image once. Failures are remembered too, so a
 * broken reference met in forty chapters is tried once. Past the per-book
 * budget every further image resolves to null, like a missing file, so the
 * import still completes.
 */
export class ImageStore {
	private readonly loaded = new Map<string, ImportImage | null>();
	private count = 0;
	private bytes = 0;
	private hasWarnedBudget = false;
	/** Distinct images left out, and stored smaller than the file had them. */
	dropped = 0;
	scaled = 0;
	/** Left out for their size alone, with the size the file declares when it does. */
	private readonly tooLarge = new Map<string, ImageDimensions | null>();

	/**
	 * `checkType` also leaves out a file whose bytes are not a known image type, and stores the type it sniffed.
	 * `limits` caps what is stored; an image still over them after preparing is left out as too large.
	 */
	constructor(
		private readonly source: ImageSource,
		private readonly prepare: PrepareImage,
		private readonly checkType = false,
		private readonly limits?: ImageLimits,
	) {}

	/** Whether `key` was left out for its size, so its figure can still show the alt text in the box. */
	isTooLarge(key: string): boolean {
		return this.tooLarge.has(key);
	}

	sizeOf(key: string): ImageDimensions | null {
		const stored = this.loaded.get(key);
		if (stored?.width && stored.height) return { width: stored.width, height: stored.height };
		return this.tooLarge.get(key) ?? null;
	}

	list(): ImportImage[] {
		return [...this.loaded.values()].filter((img): img is ImportImage => img !== null);
	}

	async load(key: string): Promise<ImportImage | null> {
		const cached = this.loaded.get(key);
		if (cached !== undefined) return cached;
		const image = await this.loadUncached(key);
		this.loaded.set(key, image);
		if (!image) this.dropped++;
		return image;
	}

	private isOverBudget(nextBytes: number): boolean {
		const over =
			this.count >= MAX_IMAGES_PER_BOOK || this.bytes + nextBytes > MAX_IMAGE_BYTES_PER_BOOK;
		if (over && !this.hasWarnedBudget) {
			this.hasWarnedBudget = true;
			console.warn("[book-import/images] image budget reached; further images are skipped");
		}
		return over;
	}

	private async loadUncached(key: string): Promise<ImportImage | null> {
		if (this.isOverBudget(0)) return null;
		const declaredSize = this.source.declaredSize(key);
		if (declaredSize !== null && declaredSize > MAX_IMAGE_BYTES) {
			console.warn(`[book-import/images] image ${key} inflates to ${declaredSize} bytes; skipping`);
			this.tooLarge.set(key, null);
			return null;
		}
		let blob: Blob | null = null;
		try {
			blob = await this.source.getBlob(key);
		} catch {
			blob = null;
		}
		if (!blob || blob.size === 0) {
			console.warn(`[book-import/images] image ${key} not found; skipping`);
			return null;
		}
		if (blob.size > MAX_IMAGE_BYTES) {
			console.warn(`[book-import/images] image ${key} is ${blob.size} bytes; skipping`);
			this.tooLarge.set(
				key,
				sniffImageDimensions(new Uint8Array(await blob.slice(0, 65536).arrayBuffer())),
			);
			return null;
		}
		const bytes = new Uint8Array(await blob.arrayBuffer());
		if (this.checkType) {
			const type = sniffImageType(bytes);
			if (!type) {
				console.warn(`[book-import/images] ${key} is not a known image type; skipping`);
				return null;
			}
			if (blob.type !== type) blob = new Blob([bytes], { type });
		}
		const size = sniffImageDimensions(bytes);
		// Over the decode cap nothing downscales it, and the reader's <img> would
		// then decode the full bitmap on every open.
		if (size && size.width * size.height > MAX_DECODE_PIXELS) {
			console.warn(`[book-import/images] image ${key} is ${size.width}x${size.height}; skipping`);
			this.tooLarge.set(key, size);
			return null;
		}
		const prepared = this.limits
			? await this.prepare(blob, size, this.limits)
			: await this.prepare(blob, size);
		if (prepared.overLimit) {
			console.warn(
				`[book-import/images] image ${key} stays over ${this.limits?.maxBytes} bytes; skipping`,
			);
			this.tooLarge.set(key, size);
			return null;
		}
		if (this.isOverBudget(prepared.blob.size)) return null;
		const dataUrl = await blobToDataUrl(prepared.blob);
		if (!dataUrl) {
			console.warn(`[book-import/images] image ${key} is not an image; skipping`);
			return null;
		}
		this.count++;
		this.bytes += prepared.blob.size;
		if (size && prepared.width > 0 && prepared.width < size.width) this.scaled++;
		return {
			key,
			mime: dataUrl.slice("data:".length, dataUrl.indexOf(";")),
			dataUrl,
			width: prepared.width,
			height: prepared.height,
			isLineArt: prepared.isLineArt,
		};
	}
}

export function blobToDataUrl(blob: Blob): Promise<string | null> {
	return new Promise((resolve) => {
		const reader = new FileReader();
		reader.onloadend = () => {
			const result = reader.result;
			resolve(typeof result === "string" && result.startsWith("data:image") ? result : null);
		};
		reader.onerror = () => resolve(null);
		reader.readAsDataURL(blob);
	});
}

/**
 * A figure holding exactly one image takes that image's intrinsic size, so the
 * reader reserves its box before the image decodes.
 */
export function sizeFigures(
	markup: BookMarkup,
	sizeOf: (key: string) => ImageDimensions | null,
): void {
	const visit = (blocks: Block[]) => {
		for (const block of blocks) {
			if (block.kind === "figure" && block.width === undefined) {
				const inside = markup.imageAnchors.filter((a) => a.at >= block.start && a.at <= block.end);
				const size = inside.length === 1 ? sizeOf(inside[0].image) : null;
				if (size && isFigureSide(size.width) && isFigureSide(size.height)) {
					block.width = size.width;
					block.height = size.height;
				}
			}
			if (block.children) visit(block.children);
		}
	};
	visit(markup.blocks);
}

/** The markup codec's bounds for a figure side. */
const isFigureSide = (n: number) => Number.isInteger(n) && n > 0 && n <= 100_000;
