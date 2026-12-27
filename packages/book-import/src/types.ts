import type { BookMarkup, PageDirection } from "@lesefluss/core";
import type { SectionHost } from "./convert/section-host";
import type { ImportReport } from "./import-report";
import type { PdfByteSource } from "./pdf/range";
import type { ImageDimensions, ImageLimits, PreparedImage } from "./utils/image-analysis";

/**
 * Normalised input to the parser pipeline. Produced by `sources/*`.
 *
 * - `bytes` variant covers file-picker, catalog downloads, share-intent file URIs.
 * - `range` variant is a file already in app storage, read range by range; the
 *   payload then carries no `original`, since the file is kept already.
 * - `text` variant covers clipboard paste and future plain-text sources. `hint`
 *   lets the source pass along a suggested title / originating URL so parsers or
 *   the commit step can populate metadata.
 */
export type RawInput =
	| { kind: "bytes"; bytes: ArrayBuffer; fileName: string; mimeType?: string }
	| { kind: "range"; source: PdfByteSource; fileName: string; mimeType?: string }
	| { kind: "text"; text: string; hint?: { title?: string; url?: string } };

export type Chapter = {
	title: string;
	startByte: number;
	/** Depth in the source's table of contents (a chapter under a part is 1); absent at the top. */
	level?: number;
};

/**
 * An external hyperlink captured at import, anchored to byte offsets in the
 * book's full `content`. Only http/https links are captured; the commit step
 * converts these to word-position ranges via the `WordIndex`.
 */
export type ImportLink = {
	href: string;
	startByte: number;
	endByte: number;
};

/**
 * An image from the book body, stored once per distinct source file. `key` is
 * the resolved archive path, unique within the book. `dataUrl` is a base64
 * data URL. `width`/`height` are intrinsic pixels (0 when unknown).
 * `isLineArt` marks a near-monochrome drawing on a bright background, which
 * the reader may invert on a dark page; photos and colour art are false.
 */
export type ImportImage = {
	key: string;
	mime: string;
	dataUrl: string;
	width: number;
	height: number;
	isLineArt: boolean;
};

/**
 * Where an image sits in the book: the UTF-8 byte offset into `content` of the
 * first text that follows it (`content` byte length for a trailing image). The
 * image itself contributes nothing to `content`, so every existing offset is
 * unaffected. The commit step converts this to a word position.
 */
export type ImportImageAnchor = {
	key: string;
	startByte: number;
	alt: string;
};

export type ProgressCallback = (pct: number) => void;

export type PdfDocumentLoadingTaskLike = {
	promise: Promise<unknown>;
	destroy?(): Promise<void>;
};

export type PdfDataRangeTransportLike = {
	onDataRange(begin: number, chunk: Uint8Array): void;
	requestDataRange(begin: number, end: number): void;
	abort(): void;
};

export type PdfjsModuleLike = {
	getDocument(params: Record<string, unknown>): PdfDocumentLoadingTaskLike;
	PDFDataRangeTransport?: new (
		length: number,
		initialData: Uint8Array | null,
	) => PdfDataRangeTransportLike;
	PDFWorker?: { create(params: { port: Worker }): { destroy(): void } };
};

/**
 * Where pdf.js reads its data files from: absolute URLs in a browser, folder
 * paths in Node, each ending in "/". Without them a PDF that needs a CMap or a
 * standard font loses that text.
 */
export type PdfAssets = {
	cMapUrl?: string;
	standardFontDataUrl?: string;
	wasmUrl?: string;
	iccUrl?: string;
};

export type LoadPdfjs = () => Promise<PdfjsModuleLike>;

export type DomParserLike = {
	parseFromString(html: string, type: DOMParserSupportedType | string): Document;
};

export type DomParserFactory = () => DomParserLike;

/** Decode, downscale and re-encode one body image for storage. The default
 *  runs on the calling thread; an app can supply a worker-backed one. */
export type PrepareImage = (
	blob: Blob,
	size: ImageDimensions | null,
	limits?: ImageLimits,
) => Promise<PreparedImage>;

/**
 * Opts a local file (EPUB, TXT, Markdown, HTML, PDF) into the book-format
 * importer, which writes markup and an import report. Absent, the legacy text
 * importers run. `createSectionHost` styles each EPUB section; without it the
 * declared cascade is used, which needs no layout engine. `now` is the clock
 * the import's time limit runs on, and `limitMs` that limit. `article` reads an
 * HTML input as a web article: only what Readability finds.
 */
export type BookFormatOptions = {
	createSectionHost?: () => SectionHost;
	now?: () => number;
	limitMs?: number;
	article?: boolean;
};

export type ImportPipelineOptions = {
	loadPdfjs?: LoadPdfjs;
	pdfAssets?: PdfAssets;
	domParser?: DomParserFactory;
	prepareImage?: PrepareImage;
	bookFormat?: BookFormatOptions;
	/**
	 * A PDF imports only as a page book, from its first pages and outline, never
	 * its whole text: one with text on its first pages throws `PDF_HAS_TEXT`.
	 */
	pageBookOnly?: boolean;
	/** The file is read by ranges from the user's storage and kept nowhere, so a comic's pages are never unpacked together. */
	streamed?: boolean;
};

export type BookProbeOptions = Pick<ImportPipelineOptions, "loadPdfjs" | "pdfAssets" | "domParser">;

/**
 * Canonical in-memory shape produced by any parser before DB commit.
 * `commitBook` is the single writer that turns this into a `Book` row.
 */
export type BookPayload = {
	content: string;
	title: string;
	author?: string | null;
	coverImage?: string | null;
	chapters?: Chapter[] | null;
	/** BCP 47 tag from the source file's metadata, verbatim. Null when absent. */
	language?: string | null;
	/** Book-level series from the source file's metadata. Null when absent. */
	seriesName?: string | null;
	/** Number within `seriesName`, decimals allowed. Null when absent. */
	seriesIndex?: number | null;
	/** Volume within `seriesName` (a comic's ComicInfo `Volume`). Null when absent. */
	seriesVolume?: string | null;
	/** The file's own blurb as plain text (a comic's ComicInfo `Summary`). Null when absent. */
	description?: string | null;
	/** External hyperlinks (byte ranges into `content`). Null when none found. */
	linkRanges?: ImportLink[] | null;
	/** Body images, one per distinct source file. Null when none found. */
	images?: ImportImage[] | null;
	/** Positions of body images, in reading order. Null when none found. */
	imageAnchors?: ImportImageAnchor[] | null;
	/** `md` only from the book-format importer; the legacy one stores Markdown as `txt`. */
	fileFormat: "txt" | "md" | "epub" | "html" | "pdf" | "cbz" | "fb2" | "docx" | "mobi";
	/** Blocks and marks over `content` (book format v1). Only the book-format importer sets it. */
	markup?: BookMarkup | null;
	/** What the book-format importer could not carry over as it was. Only that importer sets it. */
	importReport?: ImportReport | null;
	/**
	 * Original file bytes for the app to keep. Parsers set this
	 * when the format is worth preserving for future re-parse (EPUB, PDF);
	 * TXT leaves it null since `content` is already the source of truth.
	 */
	original?: { bytes: ArrayBuffer; extension: string } | null;
	/** A PDF's pages, each by the text it opens with, in page order. The app links its pages to `content` from these. */
	pageLeads?: string[] | null;
	/** Set only for a page book: a file with pages and no text (a scanned PDF, a comic). `content` is then empty. */
	pageCount?: number | null;
	/** The reading direction the file itself declares, a hint for a page book (a comic's ComicInfo). */
	pageDirection?: PageDirection | null;
};

export interface Parser {
	readonly id: string;
	canParse(input: RawInput): boolean;
	parse(
		input: RawInput,
		onProgress?: ProgressCallback,
		options?: ImportPipelineOptions,
	): Promise<BookPayload>;
}
