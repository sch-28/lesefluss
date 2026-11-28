import { coverDataUrl, encodeCover } from "@lesefluss/book-import/utils/cover-image";
import {
	type ImageDimensions,
	MAX_DECODE_PIXELS,
	sniffImageType,
	sniffRasterDimensions,
} from "@lesefluss/book-import/utils/image-analysis";
import { isCollectionCoverImage } from "@lesefluss/core";

export const COLLECTION_COVER_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
/** Raster types only: an SVG can carry script and is never decoded. */
const UPLOAD_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const COLLECTION_COVER_ACCEPT = [...UPLOAD_TYPES].join(",");

export type CollectionCoverImageResult =
	| { ok: true; image: string }
	| { ok: false; reason: string };

export type ReencodeImage = (image: Blob, size: ImageDimensions) => Promise<Blob | null>;

/**
 * A picked file as a collection picture: its type is read from its bytes, not
 * its name or the picker's MIME, its header size is capped before anything
 * decodes it, and the stored picture is always a fresh encode of the decoded
 * pixels, so nothing of the original file (metadata, trailing data) is kept.
 */
export async function prepareCollectionCoverImage(
	file: Blob,
	reencode: ReencodeImage = reencodeWithCanvas,
): Promise<CollectionCoverImageResult> {
	if (file.size > COLLECTION_COVER_UPLOAD_MAX_BYTES) {
		return { ok: false, reason: "That file is over 20 MB." };
	}
	const bytes = new Uint8Array(await file.arrayBuffer());
	const type = sniffImageType(bytes);
	if (!type || !UPLOAD_TYPES.has(type)) {
		return { ok: false, reason: "Use a JPEG, PNG, WebP or GIF image." };
	}
	const size = sniffRasterDimensions(type, bytes);
	if (!size || size.width <= 0 || size.height <= 0) {
		return { ok: false, reason: "That image could not be read." };
	}
	if (size.width * size.height > MAX_DECODE_PIXELS) {
		return { ok: false, reason: "That image is too large to open." };
	}
	let encoded: Blob | null;
	try {
		encoded = await reencode(new Blob([bytes], { type }), size);
	} catch {
		encoded = null;
	}
	if (!encoded) return { ok: false, reason: "That image could not be read." };
	const image = await coverDataUrl(encoded);
	if (!isCollectionCoverImage(image)) {
		return { ok: false, reason: "That image stays too large after shrinking. Try a simpler one." };
	}
	return { ok: true, image };
}

async function reencodeWithCanvas(image: Blob, size: ImageDimensions): Promise<Blob | null> {
	if (typeof createImageBitmap !== "function") return null;
	const bitmap = await createImageBitmap(image);
	try {
		// The header can lie about the size; the cap applies to what decoded.
		if (bitmap.width * bitmap.height > MAX_DECODE_PIXELS) return null;
		return await encodeCover(bitmap, {
			width: bitmap.width || size.width,
			height: bitmap.height || size.height,
		});
	} finally {
		bitmap.close();
	}
}
