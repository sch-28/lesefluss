import type { RawInput } from "../types";
import { BOOK_FILE_MIME_TYPES, DOCX_MIME_TYPE, isKfxName } from "../utils/file-format";

export function canParseEpub(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return (
		input.fileName.toLowerCase().endsWith(".epub") || input.mimeType === "application/epub+zip"
	);
}

export function canParseHtml(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	const name = input.fileName.toLowerCase();
	return (
		name.endsWith(".html") ||
		name.endsWith(".htm") ||
		input.mimeType === "text/html" ||
		input.mimeType === "application/xhtml+xml"
	);
}

export function canParsePdf(input: RawInput): boolean {
	if (input.kind === "text") return false;
	return input.fileName.toLowerCase().endsWith(".pdf") || input.mimeType === "application/pdf";
}

const CBZ_MIME_TYPES = new Set(["application/vnd.comicbook+zip", "application/x-cbz"]);

export function canParseCbz(input: RawInput): boolean {
	if (input.kind === "text") return false;
	return input.fileName.toLowerCase().endsWith(".cbz") || CBZ_MIME_TYPES.has(input.mimeType ?? "");
}

const FB2_MIME_TYPES = new Set([
	"application/x-fictionbook+xml",
	"application/x-fictionbook",
	"text/fb2+xml",
	"application/fb2",
	"application/x-zip-compressed-fb2",
	"application/fb2+zip",
]);

export function canParseFb2(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return /\.(fb2|fbz)$/i.test(input.fileName) || FB2_MIME_TYPES.has(input.mimeType ?? "");
}

export function canParseDocx(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return /\.docx$/i.test(input.fileName) || input.mimeType === DOCX_MIME_TYPE;
}

export function canParseMobi(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return (
		/\.(mobi|azw3|azw|prc)$/i.test(input.fileName) ||
		BOOK_FILE_MIME_TYPES.mobi.includes(input.mimeType ?? "")
	);
}

/** A KFX book is recognised only to be refused with its own message. */
export function canParseKfx(input: RawInput): boolean {
	return input.kind === "bytes" && isKfxName(input.fileName);
}

/**
 * A whole zip that may hold an FB2: any `.zip` (a `.fb2.zip` most often), and
 * a `.cbz`, since catalogs serve both as a generic zip and the name was made
 * up from that type.
 */
export function canParseZip(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return /\.(zip|cbz)$/i.test(input.fileName);
}

export function canParseMarkdown(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return input.fileName.toLowerCase().endsWith(".md") || input.mimeType === "text/markdown";
}

export function canParseTxt(input: RawInput): boolean {
	if (input.kind !== "bytes") return false;
	return (
		input.fileName.toLowerCase().endsWith(".txt") || (input.mimeType?.startsWith("text/") ?? false)
	);
}

export function canParseText(input: RawInput): boolean {
	return input.kind === "text";
}
