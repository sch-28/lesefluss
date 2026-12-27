import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { emptyImportReport } from "../import-report";
import { openPdf } from "../pdf/open";
import { openPdfSession } from "../pdf/session";
import type { BookPayload, BookProbeOptions, Chapter, Parser } from "../types";
import { COVER_MAX_SIDE, coverDataUrl, encodeCover } from "../utils/cover-image";
import { utf8ByteLength } from "../utils/encoding";
import { titleFromFileName } from "../utils/file-format";
import { assertFile, type FileInput } from "../utils/raw-input";
import { canParsePdf } from "./matchers";

/**
 * Error codes surfaced to the UI (mapped in the app's `import-errors.ts`) are those of `openPdf`.
 * A scanned PDF with no text layer imports as a page book.
 */

export const pdfParser: Parser = {
	id: "pdf",

	canParse: canParsePdf,

	async parse(input, onProgress, options): Promise<BookPayload> {
		assertFile(input);
		const pdf = await openImportPdf(input, options);

		try {
			const { title, author } = await readPdfInfo(pdf.doc, input.fileName);
			if (options?.pageBookOnly) return await scanPageBook(input, pdf, { title, author });

			// Text extraction, per page. Reserve 5% of the progress bar for the
			// cover render + chapter resolution that happen after the loop.
			const pageTexts: string[] = [];
			const { numPages } = pdf.doc;
			for (let i = 1; i <= numPages; i++) {
				const page = await pdf.page(i);
				const text = await extractPageText(page);
				pageTexts.push(text);
				page.cleanup();
				onProgress?.(Math.round((i / numPages) * 95));
			}

			const content = pageTexts.join("\n\n").trim();
			if (!content) {
				onProgress?.(100);
				return await pageBookPayload(input, pdf.doc, { title, author });
			}

			// Both only read from the loaded doc — run together. Either can fail
			// independently without aborting the import; chapters surface null,
			// the cover returns null via its own catch.
			const [chapters, coverImage] = await Promise.all([
				extractChapters(pdf.doc, pageTexts).catch(() => null),
				renderCover(pdf.doc),
			]);
			onProgress?.(100);

			return {
				content,
				title,
				author,
				coverImage,
				chapters,
				fileFormat: "pdf",
				original: originalOf(input),
				pageLeads: pageTexts.map(pageLead),
			};
		} finally {
			await pdf.close();
		}
	},
};

/** Opens a PDF held in memory with the options the import was given. */
export function openPdfDocument(bytes: ArrayBuffer, options?: BookProbeOptions) {
	return openPdf({ data: bytes }, { loadPdfjs: options?.loadPdfjs, assets: options?.pdfAssets });
}

export type ImportPdf = {
	/** The document open now; a ranged one is reopened between pages, so read it again after `page`. */
	readonly doc: PDFDocumentProxy;
	page(pageNumber: number): Promise<PDFPageProxy>;
	close(): Promise<void>;
};

/**
 * The PDF an import reads: in memory, or a stored file read by ranges, which is
 * reopened as the page view's is, so pdf.js never holds the whole file.
 */
export async function openImportPdf(
	input: FileInput,
	options?: BookProbeOptions,
): Promise<ImportPdf> {
	const pdfOptions = { loadPdfjs: options?.loadPdfjs, assets: options?.pdfAssets };
	if (input.kind === "range") {
		const session = await openPdfSession({ bytes: input.source }, pdfOptions);
		return {
			get doc() {
				return session.doc;
			},
			page: (pageNumber) => {
				session.setCurrentPage(pageNumber);
				return session.page(pageNumber);
			},
			close: () => session.close(),
		};
	}
	const { doc, close } = await openPdf({ data: input.bytes }, pdfOptions);
	return { doc, page: (pageNumber) => doc.getPage(pageNumber), close };
}

const TEXT_PROBE_PAGES = 3;

/**
 * A `pageBookOnly` import: a scan has no text layer on its first pages, and
 * the rest are never read. One that has text is a text book, read whole by the caller.
 */
export async function scanPageBook(
	input: FileInput,
	pdf: ImportPdf,
	meta: { title: string; author: string | null },
): Promise<BookPayload> {
	const probed = Math.min(TEXT_PROBE_PAGES, pdf.doc.numPages);
	for (let i = 1; i <= probed; i++) {
		const page = await pdf.page(i);
		const text = await extractPageText(page);
		page.cleanup();
		if (text.trim()) throw new Error("PDF_HAS_TEXT");
	}
	return pageBookPayload(input, pdf.doc, meta);
}

const PAGE_LEAD_CHARS = 600;

/** What of a page's text the app links that page by: enough to hold its first dozen words. */
export function pageLead(pageText: string): string {
	return pageText.slice(0, PAGE_LEAD_CHARS);
}

/** A scanned PDF: no text to read, so it is kept as its pages, with page 1 as the cover. */
export async function pageBookPayload(
	input: FileInput,
	doc: PDFDocumentProxy,
	meta: { title: string; author: string | null },
): Promise<BookPayload> {
	return {
		content: "",
		...meta,
		coverImage: await renderCover(doc),
		chapters: null,
		fileFormat: "pdf",
		original: originalOf(input),
		importReport: emptyImportReport(),
		pageCount: doc.numPages,
	};
}

/** The stored file is the original already; bytes in memory are kept as it. */
export function originalOf(input: FileInput): BookPayload["original"] {
	return input.kind === "bytes" ? { bytes: input.bytes, extension: "pdf" } : null;
}

export async function readPdfInfo(
	doc: PDFDocumentProxy,
	fileName: string,
): Promise<{ title: string; author: string | null }> {
	const meta = await doc.getMetadata().catch(() => null);
	const info = (meta?.info ?? {}) as { Title?: string; Author?: string };
	return {
		title: info.Title?.trim() || titleFromFileName(fileName),
		author: info.Author?.trim() || null,
	};
}

/**
 * Title and author without touching a page. Rendering a cover would cost more
 * than the rest of a folder scan combined, so a probed PDF has none.
 */
export async function probePdf(
	bytes: ArrayBuffer,
	fileName: string,
	options?: BookProbeOptions,
): Promise<{ title: string; author: string | null }> {
	const { doc, close } = await openPdfDocument(bytes, options);
	try {
		return await readPdfInfo(doc, fileName);
	} finally {
		await close();
	}
}

// ─── Page text extraction ──────────────────────────────────────────────────

/** Fraction of item height within which two items are considered the same line. */
const LINE_Y_TOLERANCE = 0.5;
/** Multiplier on median line height above which we emit a paragraph break. */
const PARAGRAPH_GAP_FACTOR = 1.5;
/** Widest line spacing, in line heights, still read as one paragraph's lines: double spacing. */
const MAX_LINE_SPACING = 2.4;
/** How far past the page's own line spacing a gap must be to part two paragraphs. */
const SPACED_GAP_FACTOR = 1.2;
/** A widely spaced line that ends before this share of the text's width ends its paragraph. */
const SHORT_LINE = 0.75;
/** Gap before a line's last run, in line heights, that marks a contents or table row. */
const ROW_GAP = 3;
const DOT_LEADER = /(?:\.\s?){4,}\s*\S{1,8}$/;
const SENTENCE_END = /[.!?…:]["'”’»)]*$/;

/** Fraction of a line's height that a gap between two runs must pass to part their words. */
const WORD_GAP = 0.2;

/**
 * A glyph run in the PDF's own units: `x` its left edge, `width` its advance, `font` pdf.js's name
 * for its font, `spaced` where a gap without a space character parts it from the run before, as
 * between two columns or table cells.
 */
export type PageTextRun = { x: number; width: number; text: string; font: string; spaced?: true };

export type PageTextLine = { y: number; height: number; text: string; runs: PageTextRun[] };

/**
 * A page's text as lines, top first: glyph runs on one baseline (within half an
 * item's height, as font sizes vary) joined left to right. `y` is the PDF's own,
 * growing upward.
 */
export function pageTextLines(items: readonly object[]): PageTextLine[] {
	// `items` also contains marked-content objects (no `str`/`transform`); filter them.
	const textItems = items.filter((it): it is TextItem => "str" in it && "transform" in it);
	const lines: { y: number; height: number; items: TextItem[] }[] = [];
	for (const item of textItems) {
		const y = item.transform[5];
		const height = item.height || 1;
		const existing = lines.find(
			(l) => Math.abs(l.y - y) <= Math.max(l.height, height) * LINE_Y_TOLERANCE,
		);
		if (existing) {
			existing.items.push(item);
			if (height > existing.height) existing.height = height;
		} else {
			lines.push({ y, height, items: [item] });
		}
	}
	lines.sort((a, b) => b.y - a.y);
	return lines.map((line) => {
		const runs: PageTextRun[] = [];
		for (const it of line.items.sort((a, b) => a.transform[4] - b.transform[4])) {
			const run: PageTextRun = {
				x: it.transform[4],
				width: it.width,
				text: it.str,
				font: it.fontName,
			};
			const before = runs.at(-1);
			if (before && isWordGap(before, run, line.height)) run.spaced = true;
			runs.push(run);
		}
		return {
			y: line.y,
			height: line.height,
			text: runs
				.map((run) => (run.spaced ? ` ${run.text}` : run.text))
				.join("")
				.replace(/\s+/g, " ")
				.trim(),
			runs,
		};
	});
}

function isWordGap(before: PageTextRun, run: PageTextRun, height: number): boolean {
	if (/\s$/.test(before.text) || /^\s/.test(run.text)) return false;
	return run.x - (before.x + before.width) > height * WORD_GAP;
}

/**
 * Turn a single PDF page's positioned glyph runs into plain text with soft
 * line-wrapping reflowed and paragraph boundaries preserved.
 *
 * V1 assumes single-column body text — multi-column layouts will interleave.
 * Follow-up PR can cluster items by x-coordinate bands before line grouping.
 */
export async function extractPageText(page: PDFPageProxy): Promise<string> {
	const lines = pageTextLines((await page.getTextContent()).items);
	if (lines.length === 0) return "";
	const lineStrings = lines.map((line) => line.text);

	// Compute inter-line gaps for paragraph detection.
	const lineHeights = lines.map((l) => l.height).filter((h) => h > 0);
	const medianLineHeight = median(lineHeights) || 12;
	const startsParagraph = paragraphStarts(lines, medianLineHeight);

	let out = "";
	for (let i = 0; i < lineStrings.length; i++) {
		const current = lineStrings[i];
		if (!current) continue;

		if (i === 0) {
			out = current;
			continue;
		}

		if (startsParagraph(i)) {
			out += `\n\n${current}`;
			continue;
		}

		// Soft-wrap reflow. Hyphenated line-break: drop the hyphen and join.
		if (out.endsWith("-") && /^[a-z]/.test(current)) {
			out = `${out.slice(0, -1)}${current}`;
		} else {
			out += ` ${current}`;
		}
	}

	return out.trim();
}

/**
 * Whether line `i` starts a paragraph. A page set with 1.5 or double line
 * spacing has every gap past the usual threshold, so there a gap is measured
 * against the page's own spacing, and a paragraph also ends at a line that stops
 * short, at a contents or table row, and before a first-line indent.
 */
function paragraphStarts(
	lines: readonly PageTextLine[],
	lineHeight: number,
): (i: number) => boolean {
	const gapBefore = (i: number) => lines[i - 1].y - lines[i].y;
	const threshold = lineHeight * PARAGRAPH_GAP_FACTOR;
	const gaps = lines
		.slice(1)
		.map((_, i) => gapBefore(i + 1))
		.sort((a, b) => a - b);
	// Low, not the median: on a page of short dialogue most gaps part paragraphs.
	const spacing = gaps[Math.floor(gaps.length / 5)] ?? 0;
	if (spacing <= threshold || spacing > lineHeight * MAX_LINE_SPACING) {
		return (i) => gapBefore(i) > threshold;
	}
	const ends = lines.map((line) => Math.max(...line.runs.map((run) => run.x + run.width)));
	const left = Math.min(...lines.map((line) => line.runs[0].x));
	const shortOf = left + (Math.max(...ends) - left) * SHORT_LINE;
	const isIndentAfterSentence = (i: number) =>
		SENTENCE_END.test(lines[i - 1].text) &&
		lines[i].runs[0].x - lines[i - 1].runs[0].x > lineHeight * 0.8;
	return (i) =>
		gapBefore(i) > spacing * SPACED_GAP_FACTOR ||
		ends[i - 1] < shortOf ||
		isRow(lines[i - 1]) ||
		isIndentAfterSentence(i);
}

/** A title and its page number, or the cells of a table, apart on one line. */
function isRow({ runs, height, text }: PageTextLine): boolean {
	const inked = runs.filter((run) => run.text.trim());
	const last = inked.at(-1);
	const before = inked.at(-2);
	if (!last || !before) return DOT_LEADER.test(text);
	return last.x - (before.x + before.width) > height * ROW_GAP || DOT_LEADER.test(text);
}

type OutlineNode = {
	title: string;
	dest: string | unknown[] | null;
	items: OutlineNode[];
};

/**
 * Map the PDF's outline (bookmarks) to `Chapter[]` keyed by UTF-8 byte
 * offsets in the concatenated `content` string the parser builds.
 */
async function extractChapters(
	doc: PDFDocumentProxy,
	pageTexts: string[],
): Promise<Chapter[] | null> {
	const entries = await readOutline(doc);
	if (entries.length === 0) return null;

	const pageOffsets: number[] = new Array(pageTexts.length);
	let cumulative = 0;
	for (let i = 0; i < pageTexts.length; i++) {
		pageOffsets[i] = cumulative;
		cumulative += utf8ByteLength(pageTexts[i]) + (i < pageTexts.length - 1 ? 2 : 0);
	}

	const chapters: Chapter[] = [];
	for (const { title, level, pageIndex } of entries) {
		if (pageIndex < pageOffsets.length)
			chapters.push({ title, startByte: pageOffsets[pageIndex], ...(level > 0 && { level }) });
	}
	if (chapters.length === 0) return null;

	chapters.sort((a, b) => a.startByte - b.startByte);
	const deduped: Chapter[] = [];
	for (const ch of chapters) {
		if (deduped.length === 0 || deduped[deduped.length - 1].startByte !== ch.startByte) {
			deduped.push(ch);
		}
	}
	return deduped;
}

/** The outline's entries in document order, each with a title and the page it points at. */
export async function readOutline(
	doc: PDFDocumentProxy,
	beforeEntry: () => void = () => {},
): Promise<{ title: string; level: number; pageIndex: number }[]> {
	const outline = (await doc.getOutline().catch(() => null)) as OutlineNode[] | null;
	const entries: { title: string; level: number; pageIndex: number }[] = [];
	const visit = async (node: OutlineNode, level: number): Promise<void> => {
		beforeEntry();
		const pageIndex = await resolvePageIndex(doc, node.dest);
		const title = node.title?.trim();
		if (pageIndex !== null && pageIndex >= 0 && title) entries.push({ title, level, pageIndex });
		for (const child of node.items ?? []) await visit(child, level + 1);
	};
	for (const node of outline ?? []) await visit(node, 0);
	return entries;
}

/** The 0-based page a PDF destination (a name or an explicit array) points at, or null. */
export async function resolvePageIndex(
	doc: PDFDocumentProxy,
	dest: OutlineNode["dest"],
): Promise<number | null> {
	if (!dest) return null;
	try {
		const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
		if (!Array.isArray(explicit) || explicit.length === 0) return null;
		const ref = explicit[0];
		return await doc.getPageIndex(ref as { num: number; gen: number });
	} catch {
		return null;
	}
}

/** Render page 1 to a cover data URL. Cover extraction is best-effort. */
export async function renderCover(doc: PDFDocumentProxy): Promise<string | null> {
	try {
		const page = await doc.getPage(1);
		const base = page.getViewport({ scale: 1 });
		const scale = Math.min(1, COVER_MAX_SIDE / Math.max(base.width, base.height));
		const viewport = page.getViewport({ scale });

		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.floor(viewport.width));
		canvas.height = Math.max(1, Math.floor(viewport.height));
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;

		await page.render({ canvasContext: ctx, viewport, canvas }).promise;
		const encoded = await encodeCover(canvas, { width: canvas.width, height: canvas.height });
		return encoded ? coverDataUrl(encoded) : null;
	} catch {
		return null;
	}
}

function median(values: number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
