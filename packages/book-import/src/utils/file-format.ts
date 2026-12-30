/**
 * Book formats as seen from a *file name*, before anything is read.
 *
 * Deliberately not `BookPayload["fileFormat"]`: Markdown parses to `txt`, but a
 * folder scan still has to show and filter it as its own format. Use this when
 * all you have is a name; use the `matchers.ts` predicates once you have bytes
 * and a mime type.
 */
export type BookFileFormat =
	| "txt"
	| "md"
	| "epub"
	| "html"
	| "pdf"
	| "cbz"
	| "fb2"
	| "docx"
	| "mobi";

// Null-prototype: a file named `x.constructor` or `x.__proto__` would otherwise
// resolve through Object.prototype and return a function where a format belongs,
// which `?? null` cannot catch.
const EXTENSION_FORMATS: Record<string, BookFileFormat> = Object.assign(Object.create(null), {
	txt: "txt",
	md: "md",
	epub: "epub",
	html: "html",
	htm: "html",
	pdf: "pdf",
	cbz: "cbz",
	fb2: "fb2",
	fbz: "fb2",
	docx: "docx",
	mobi: "mobi",
	azw3: "mobi",
	azw: "mobi",
	prc: "mobi",
});

export const BOOK_FILE_EXTENSIONS: readonly string[] = Object.keys(EXTENSION_FORMATS);

export const DOCX_MIME_TYPE =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * The MIME types other apps and pickers name each format by. Android's share
 * and "Open with" filters and the web app's file handlers list these; a test
 * fails when they drift apart.
 */
export const BOOK_FILE_MIME_TYPES: Readonly<Record<BookFileFormat, readonly string[]>> = {
	txt: ["text/plain"],
	md: ["text/markdown", "text/x-markdown"],
	epub: ["application/epub+zip"],
	html: ["text/html", "application/xhtml+xml"],
	pdf: ["application/pdf"],
	cbz: ["application/vnd.comicbook+zip", "application/x-cbz"],
	fb2: [
		"application/x-fictionbook+xml",
		"application/x-fictionbook",
		"text/fb2+xml",
		"application/x-zip-compressed-fb2",
	],
	docx: [DOCX_MIME_TYPE],
	mobi: [
		"application/x-mobipocket-ebook",
		"application/vnd.amazon.ebook",
		"application/vnd.amazon.mobi8-ebook",
	],
};

/** Generic types a .cbz often arrives as; the import takes them by the .cbz name only. */
export const GENERIC_COMIC_MIME_TYPES: readonly string[] = [
	"application/zip",
	"application/octet-stream",
];

/**
 * A CBR is imported only by the Android app, which converts it to a CBZ
 * natively: Android's share and "Open with"
 * filters list these, the web picker and file handlers do not.
 */
export const ANDROID_ONLY_FILE_EXTENSIONS: readonly string[] = ["cbr"];
export const CBR_MIME_TYPES: readonly string[] = [
	"application/vnd.comicbook-rar",
	"application/x-cbr",
];
export const ANDROID_ONLY_FILE_MIME_TYPES: readonly string[] = CBR_MIME_TYPES;
/** Generic types a .cbr often arrives as; taken by the .cbr name only. */
export const GENERIC_RAR_MIME_TYPES: readonly string[] = [
	"application/vnd.rar",
	"application/x-rar-compressed",
];

/** Each importable MIME type with its extensions, as a web manifest's file handler accepts them. */
export function bookFileAccept(): Record<string, string[]> {
	const accept: Record<string, string[]> = {};
	for (const ext of BOOK_FILE_EXTENSIONS) {
		const format = EXTENSION_FORMATS[ext];
		if (!format) continue;
		for (const mime of BOOK_FILE_MIME_TYPES[format]) {
			accept[mime] = [...(accept[mime] ?? []), `.${ext}`];
		}
	}
	return accept;
}

/** A zipped FB2 named the way Flibusta and most libraries ship it. */
export const isZippedFb2Name = (fileName: string) => /\.fb2\.zip$/i.test(fileName);

/** A Kindle KFX book: not importable, but recognised so it is refused with its own message. */
export const isKfxName = (fileName: string) => /\.kfx$/i.test(fileName);

/** The format `fileName` implies, or null when the extension isn't importable. */
export function bookFormatForFileName(fileName: string): BookFileFormat | null {
	if (isZippedFb2Name(fileName)) return "fb2";
	const dot = fileName.lastIndexOf(".");
	if (dot <= 0) return null;
	return EXTENSION_FORMATS[fileName.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * Last-resort title for a file whose own metadata gives none. Only a recognised
 * book extension is stripped, so `Vol. 2` keeps its suffix.
 */
export function titleFromFileName(fileName: string): string {
	if (isZippedFb2Name(fileName)) return fileName.slice(0, -".fb2.zip".length);
	return bookFormatForFileName(fileName) ? fileName.slice(0, fileName.lastIndexOf(".")) : fileName;
}
