import { coverDataUrl, encodeCover } from "@lesefluss/book-import/utils/cover-image";
import {
	type ImageDimensions,
	MAX_DECODE_PIXELS,
	sniffImageType,
	sniffRasterDimensions,
} from "@lesefluss/book-import/utils/image-analysis";
import {
	BOOK_CUSTOM_COVER_MAX_CHARS,
	COLLECTION_COVER_MAX_CHARS,
	GLOSSARY_IMAGE_MAX_CHARS,
	isInlineImage,
} from "@lesefluss/core";

export const COLLECTION_COVER_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
/** Raster types only: an SVG can carry script and is never decoded. */
const UPLOAD_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const IMAGE_UPLOAD_ACCEPT = [...UPLOAD_TYPES].join(",");
/** Side of a glossary picture: an avatar never draws it larger than this at 2x. */
export const GLOSSARY_IMAGE_SIDE = 128;

export type PickedImageResult = { ok: true; image: string } | { ok: false; reason: string };

export type ReencodeImage = (image: Blob, size: ImageDimensions) => Promise<Blob | null>;

export const prepareCollectionCoverImage = (file: Blob, reencode?: ReencodeImage) =>
	preparePickedImage(file, COLLECTION_COVER_MAX_CHARS, reencode);

export const prepareBookCoverImage = (file: Blob, reencode?: ReencodeImage) =>
	preparePickedImage(file, BOOK_CUSTOM_COVER_MAX_CHARS, reencode);

/** A centre square, scaled to `GLOSSARY_IMAGE_SIDE`. */
export const prepareGlossaryImage = (file: Blob, reencode: ReencodeImage = reencodeSquare) =>
	preparePickedImage(file, GLOSSARY_IMAGE_MAX_CHARS, reencode);

/**
 * A picked file as a stored picture of at most `maxChars`: its type is read from its bytes, not
 * its name or the picker's MIME, its header size is capped before anything
 * decodes it, and the stored picture is always a fresh encode of the decoded
 * pixels, so nothing of the original file (metadata, trailing data) is kept.
 */
async function preparePickedImage(
	file: Blob,
	maxChars: number,
	reencode: ReencodeImage = reencodeWithCanvas,
): Promise<PickedImageResult> {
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
	if (!isInlineImage(image, maxChars)) {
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

async function reencodeSquare(image: Blob): Promise<Blob | null> {
	if (typeof createImageBitmap !== "function") return null;
	const decoded = await createImageBitmap(image);
	let square: ImageBitmap | null = null;
	try {
		// The header can lie about the size; the cap applies to what decoded.
		if (decoded.width * decoded.height > MAX_DECODE_PIXELS) return null;
		const side = Math.min(decoded.width, decoded.height);
		square = await createImageBitmap(
			decoded,
			Math.floor((decoded.width - side) / 2),
			Math.floor((decoded.height - side) / 2),
			side,
			side,
			{
				resizeWidth: GLOSSARY_IMAGE_SIDE,
				resizeHeight: GLOSSARY_IMAGE_SIDE,
				resizeQuality: "high",
			},
		);
		return await encodeCover(square, { width: GLOSSARY_IMAGE_SIDE, height: GLOSSARY_IMAGE_SIDE });
	} finally {
		square?.close();
		decoded.close();
	}
}
