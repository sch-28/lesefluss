import {
	type ImageDimensions,
	sniffImageType,
	sniffRasterDimensions,
} from "../utils/image-analysis";

/** Enough of a page for its header, past the EXIF and colour profile a scan carries. */
export const PAGE_HEAD_BYTES = 256 * 1024;

/**
 * The largest page decoded, at full size, before it is drawn smaller: a
 * 4000 x 6000 scan decodes on a phone (spike LESE-262.22), a crafted header
 * past this would ask the decoder for gigabytes.
 */
export const MAX_PAGE_PIXELS = 40_000_000;

const PAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export type PageImage = { type: string; size: ImageDimensions };

/**
 * What a page's bytes are, by their own magic and header, whatever the entry
 * is named. Null for anything but a JPEG, PNG, GIF or WebP with a usable size.
 */
export function pageImageOf(bytes: Uint8Array): PageImage | null {
	const type = sniffImageType(bytes);
	if (!type || !PAGE_TYPES.has(type)) return null;
	const stored = sniffRasterDimensions(type, bytes);
	if (!stored || !(stored.width > 0 && stored.height > 0)) return null;
	// The decoder turns a JPEG by its EXIF orientation, so the page is the turned size.
	const isTurned = type === "image/jpeg" && jpegOrientation(bytes) >= 5;
	const size = isTurned ? { width: stored.height, height: stored.width } : stored;
	return { type, size };
}

/** The EXIF orientation (1-8) of a JPEG's first APP1 segment, 1 when it has none. */
export function jpegOrientation(bytes: Uint8Array): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let at = 2;
	while (at + 4 <= view.byteLength && view.getUint8(at) === 0xff) {
		const marker = view.getUint8(at + 1);
		if (marker === 0xda || marker === 0xd9) break;
		const length = view.getUint16(at + 2);
		if (marker === 0xe1) {
			const orientation = exifOrientation(view, at + 4, Math.min(at + 2 + length, view.byteLength));
			if (orientation !== null) return orientation;
		}
		at += 2 + length;
	}
	return 1;
}

/** Null when the segment is not Exif (an XMP one, say), so a later one is read. */
function exifOrientation(view: DataView, start: number, end: number): number | null {
	const tiff = start + 6;
	if (tiff + 8 > end || view.getUint32(start) !== 0x45786966) return null;
	const isLittle = view.getUint16(tiff) === 0x4949;
	const ifd = tiff + view.getUint32(tiff + 4, isLittle);
	if (ifd + 2 > end) return 1;
	const count = view.getUint16(ifd, isLittle);
	for (let i = 0; i < count; i++) {
		const tag = ifd + 2 + i * 12;
		if (tag + 12 > end) break;
		if (view.getUint16(tag, isLittle) !== 0x0112) continue;
		const value = view.getUint16(tag + 8, isLittle);
		return value >= 1 && value <= 8 ? value : 1;
	}
	return 1;
}

export function isDecodable(size: ImageDimensions): boolean {
	return size.width * size.height <= MAX_PAGE_PIXELS;
}
