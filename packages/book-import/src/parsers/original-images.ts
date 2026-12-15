import { type ImageSource, ImageStore } from "../convert/image-store";
import type { ImportImage, PrepareImage } from "../types";
import { type ImageLimits, prepareImage } from "../utils/image-analysis";
import { docxImageSource } from "./docx";
import { loadEpubImages } from "./epub";
import { fb2ImageSource } from "./fb2";
import { mobiImageSource } from "./mobi/parser";

const SOURCES: Record<string, (bytes: ArrayBuffer) => ImageSource | Promise<ImageSource>> = {
	fb2: fb2ImageSource,
	docx: docxImageSource,
	mobi: mobiImageSource,
};

/**
 * Loads the named body images from a book's original, read as the format the
 * book was imported from (`fileFormat`). Null for a format that has no images
 * to read back; keys that cannot be loaded are left out, like at import.
 */
export async function loadOriginalImages(
	fileFormat: string,
	bytes: ArrayBuffer,
	keys: readonly string[],
	prepare: PrepareImage = prepareImage,
	limits?: ImageLimits,
): Promise<ImportImage[] | null> {
	if (fileFormat === "epub") return loadEpubImages(bytes, keys, prepare, limits);
	const open = SOURCES[fileFormat];
	if (!open) return null;
	const store = new ImageStore(await open(bytes), prepare, true, limits);
	for (const key of keys) await store.load(key);
	return store.list();
}
