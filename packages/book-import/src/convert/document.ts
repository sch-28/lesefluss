import { type BookMarkup, checkBookMarkup, MARKUP_LIMITS, storableText } from "@lesefluss/core";
import { countUnknownElements, emptyImportReport, type ImportReport } from "../import-report";
import type {
	BookPayload,
	Chapter,
	DomParserLike,
	ImportImage,
	ImportImageAnchor,
	ImportLink,
} from "../types";
import type { ImportDeadline } from "../utils/import-limits";
import { assemble, legacyColumns, type SectionResult, type TocTarget } from "./assemble";
import { convertSection } from "./convert";
import { type ImageStore, sizeFigures } from "./image-store";
import { type ParsedSection, sanitizeSection } from "./sanitize";
import { declaredSectionHost } from "./section-host";

export interface ConvertedDocument {
	text: string;
	markup: BookMarkup;
	chapters: Chapter[];
	linkRanges: ImportLink[];
	imageAnchors: ImportImageAnchor[];
	/** The images the markup names, when the document was given an image store. */
	images: ImportImage[];
	report: ImportReport;
}

/** Path the single document of a non-archive file is converted under. */
export const DOCUMENT_PATH = "/document.html";

/** Headings this deep and shallower become chapters when the file has no table of contents. */
const CHAPTER_HEADING_DEPTH = 3;

/**
 * Converts one standalone document (a TXT, Markdown, HTML or PDF file turned
 * into HTML) with the declared cascade, the same converter EPUB sections go
 * through. It has no archive, so nothing outside the document is read: an
 * image is kept only when `images` holds it under its `src` (a format that
 * embeds its pictures), else left out. `toc` names chapters by element id,
 * and without one the headings are the chapters.
 */
export async function convertDocument(
	parsed: ParsedSection,
	options: {
		toc?: readonly { title: string; level: number; id: string }[];
		deadline: ImportDeadline;
		images?: ImageStore;
	},
): Promise<ConvertedDocument> {
	options.deadline.check();
	await sanitizeSection(parsed, DOCUMENT_PATH, async () => null);
	const loaded = await declaredSectionHost.load(parsed);
	let converted: ReturnType<typeof convertSection>;
	try {
		converted = convertSection(loaded.body, loaded.styleOf, {
			sectionPath: DOCUMENT_PATH,
			beforeElement: () => options.deadline.check(),
		});
	} finally {
		loaded.dispose();
	}

	const report = emptyImportReport();
	countUnknownElements(report, converted.unknownElements);
	report.linksDropped = converted.droppedLinks;
	const store = options.images;
	const images: SectionResult["images"] = [];
	for (const image of converted.images) {
		if (store && image.src && ((await store.load(image.src)) || store.isTooLarge(image.src))) {
			images.push({
				at: image.at,
				key: image.src,
				alt: storableText(image.alt).slice(0, MARKUP_LIMITS.imageAltChars),
			});
		} else report.imagesDropped++;
	}

	const toc: TocTarget[] = (options.toc ?? []).map((entry) => ({
		title: chapterTitle(entry.title),
		level: Math.min(entry.level, MARKUP_LIMITS.chapterLevel),
		path: DOCUMENT_PATH,
		fragment: entry.id,
	}));
	const assembled = assemble(
		[{ path: DOCUMENT_PATH, converted, images }],
		toc.filter((entry) => entry.title),
		[],
		DOCUMENT_PATH,
	);
	let markup = assembled.markup;
	if (!options.toc) {
		const check = checkBookMarkup(
			{ ...markup, chapters: headingChapters(assembled.text, markup) },
			assembled.text,
		);
		if (check.ok) markup = check.markup;
	}
	if (store) {
		sizeFigures(markup, (key) => store.sizeOf(key));
		report.imagesDropped += assembled.imagesDropped;
		report.imagesScaled += store.scaled;
	}
	report.structuresDropped = assembled.structuresDropped;
	return {
		text: assembled.text,
		markup,
		...legacyColumns(assembled.text, markup),
		images: store?.list() ?? [],
		report,
	};
}

function chapterTitle(raw: string): string {
	return storableText(raw.replace(/\s+/g, " ").trim()).slice(0, MARKUP_LIMITS.chapterTitleChars);
}

/** Chapters at the headings already checked with the markup, nested below the shallowest level used. */
function headingChapters(text: string, markup: BookMarkup): BookMarkup["chapters"] {
	const headings = markup.headings.filter((h) => h.level <= CHAPTER_HEADING_DEPTH);
	let top = Number.POSITIVE_INFINITY;
	for (const h of headings) top = Math.min(top, h.level);
	const chapters: BookMarkup["chapters"] = [];
	for (const h of headings) {
		const title = chapterTitle(text.slice(h.start, h.end));
		if (!title || chapters[chapters.length - 1]?.start === h.start) continue;
		chapters.push({ title, start: h.start, ...(h.level > top && { level: h.level - top }) });
	}
	return chapters;
}

/** An empty HTML document to build a file's content in, node by node. */
export function blankDocument(parser: DomParserLike): ParsedSection {
	const doc = parser.parseFromString(
		"<!DOCTYPE html><html><head></head><body></body></html>",
		"text/html",
	);
	return { doc, mime: "text/html" };
}

export function documentPayload(
	converted: ConvertedDocument,
	meta: Pick<BookPayload, "title" | "author" | "fileFormat"> & Partial<BookPayload>,
): BookPayload {
	return {
		coverImage: null,
		original: null,
		...meta,
		content: converted.text,
		chapters: converted.chapters.length > 0 ? converted.chapters : null,
		linkRanges: converted.linkRanges.length > 0 ? converted.linkRanges : null,
		markup: converted.markup,
		importReport: converted.report,
	};
}
