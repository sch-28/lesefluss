import {
	type Block,
	type BookMarkup,
	MARKUP_LIMITS,
	storableText,
	textOffset,
} from "@lesefluss/core";
import type { Book as EpubBook } from "epubjs";
import type { NavItem } from "epubjs/types/navigation";
import { bytesSource } from "../comic/archive";
import { type FixedLayoutArchive, openFixedLayoutArchive } from "../comic/fxl";
import { renderTextPageCover } from "../comic/fxl-cover";
import {
	assemble,
	legacyColumns,
	type PageListEntry,
	type SectionResult,
	type TocTarget,
} from "../convert/assemble";
import { type ConvertedSection, convertSection, resolveHref } from "../convert/convert";
import {
	elementsOf,
	parseSection,
	type ReadArchiveText,
	sanitizeSection,
} from "../convert/sanitize";
import { declaredSectionHost, type LoadedSection, type SectionHost } from "../convert/section-host";
import { countUnknownElements, emptyImportReport } from "../import-report";
import type { BookPayload, DomParserLike, Parser, PrepareImage } from "../types";
import { BLOB_IMAGE_LIMITS, type ImageDimensions, prepareImage } from "../utils/image-analysis";
import {
	assertArchiveWithinLimit,
	ImportDeadline,
	ImportLimitError,
	MAX_TEXT_ENTRY_BYTES,
} from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { renderComicCover } from "./cbz";
import {
	extractCover,
	ImageStore,
	openEpubBook,
	readEpubMetadata,
	readEpubSeries,
	resolveArchivePath,
	zipEntryUncompressedSize,
} from "./epub";
import { canParseEpub } from "./matchers";

export type { PageListEntry } from "../convert/assemble";

const EXTERNAL_SRC_RE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * The book-format EPUB importer: canonical text plus blocks and marks (book
 * format v1), with headings out of band. Client only; opted into through
 * `ImportPipelineOptions.bookFormat` (see `pickParser`). A fixed-layout book
 * imports as a page book; one with a page that cannot be read is refused with
 * `EPUB_FIXED_LAYOUT`. Throws `EPUB_STYLE_FAILED` when the section
 * host fails a section twice, and `IMPORT_TOO_LARGE` / `IMPORT_TIMEOUT` past
 * the limits in `import-limits`.
 */
export const epubFormatParser: Parser = {
	id: "epub-format",
	canParse: canParseEpub,
	async parse(input, onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		await assertArchiveWithinLimit(input.bytes, deadline);
		const book = await openEpubBook(input.bytes);
		try {
			return await parseBook(book, input.fileName, input.bytes, onProgress, {
				host: options?.bookFormat?.createSectionHost?.() ?? declaredSectionHost,
				domParser: options?.domParser?.() ?? new DOMParser(),
				prepare: options?.prepareImage ?? prepareImage,
				deadline,
			});
		} finally {
			book.destroy();
		}
	},
};

/**
 * Whether the package declares a fixed layout for every spine item: the EPUB 3
 * `rendition:layout` property (globally or per itemref), the Kindle
 * `fixed-layout` meta, or Apple's display options.
 */
export function isFixedLayoutPackage(opf: string, appleDisplayOptions: string | null): boolean {
	if (
		appleDisplayOptions &&
		/<option\s+name\s*=\s*["']fixed-layout["']\s*>\s*true\s*</i.test(appleDisplayOptions)
	) {
		return true;
	}
	if (/<meta\b[^>]*\bname\s*=\s*["']fixed-layout["'][^>]*\bcontent\s*=\s*["']true["']/i.test(opf))
		return true;
	const globalFixed =
		/<meta\b[^>]*\bproperty\s*=\s*["']rendition:layout["'][^>]*>\s*pre-paginated\s*</i.test(opf);
	const itemrefs = opf.match(/<itemref\b[^>]*>/gi) ?? [];
	if (itemrefs.length === 0) return globalFixed;
	return itemrefs.every((ref) => {
		const props = ref.match(/\bproperties\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
		if (/\brendition:layout-pre-paginated\b/.test(props)) return true;
		if (/\brendition:layout-reflowable\b/.test(props)) return false;
		return globalFixed;
	});
}

interface ParseContext {
	host: SectionHost;
	domParser: DomParserLike;
	prepare: PrepareImage;
	deadline: ImportDeadline;
}

function safeDecode(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}

function packageDir(book: EpubBook): string {
	const { packagePath } = book.container as { packagePath?: string };
	const path = `/${(packagePath ?? "").replace(/^\/+/, "")}`;
	return path.replace(/[^/]*$/, "");
}

function archiveReader(book: EpubBook): ReadArchiveText {
	const cache = new Map<string, Promise<string | null>>();
	return (path) => {
		let pending = cache.get(path);
		if (!pending) {
			pending = (async () => {
				const size = zipEntryUncompressedSize(book, path);
				if (size !== null && size > MAX_TEXT_ENTRY_BYTES) return null;
				try {
					const text = await book.archive.getText(path);
					return typeof text === "string" ? text : null;
				} catch {
					return null;
				}
			})();
			cache.set(path, pending);
		}
		return pending;
	};
}

async function readFixedLayoutInputs(
	book: EpubBook,
	read: ReadArchiveText,
): Promise<[string | null, string | null]> {
	const { packagePath } = book.container as { packagePath?: string };
	const opf = packagePath ? await read(`/${packagePath.replace(/^\/+/, "")}`) : null;
	const apple = await read("/META-INF/com.apple.ibooks.display-options.xml");
	return [opf, apple];
}

async function loadStyled(
	host: SectionHost,
	parsed: Parameters<SectionHost["load"]>[0],
	path: string,
): Promise<LoadedSection> {
	if (host === declaredSectionHost) return declaredSectionHost.load(parsed);
	try {
		return await host.load(parsed);
	} catch (first) {
		console.warn(`[book-import/epub-format] ${path}: styling frame failed, retrying:`, first);
	}
	try {
		return await host.load(parsed);
	} catch (err) {
		// Falling back to declared styles would change block/inline per section,
		// so the text would depend on timing; refuse the book instead.
		console.warn(`[book-import/epub-format] ${path}: styling frame failed twice:`, err);
		throw new StyleFailedError();
	}
}

class StyleFailedError extends Error {
	constructor() {
		super("EPUB_STYLE_FAILED");
	}
}

function yieldToUi(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function tocTargets(
	items: NavItem[],
	navPath: string,
	level: number,
	out: TocTarget[],
): TocTarget[] {
	for (const item of items) {
		const resolved = item.href ? resolveHref(navPath, item.href) : null;
		const title = storableText((item.label ?? "").replace(/\s+/g, " ").trim()).slice(
			0,
			MARKUP_LIMITS.chapterTitleChars,
		);
		if (resolved && "path" in resolved && title) {
			out.push({
				title,
				level: Math.min(level, MARKUP_LIMITS.chapterLevel),
				path: resolved.path,
				fragment: resolved.fragment,
			});
		}
		if (item.subitems?.length) tocTargets(item.subitems, navPath, level + 1, out);
	}
	return out;
}

/**
 * The page list of an EPUB 3 nav (`epub:type="page-list"`) or an NCX
 * `pageList`, labels as written: epubjs parses them as integers and loses
 * roman numerals.
 */
export function readPageList(source: string, parser: DomParserLike): PageListEntry[] {
	const doc = parser.parseFromString(source, "application/xml");
	const all = elementsOf(doc);
	const out: PageListEntry[] = [];
	const text = (el: Element | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
	const inside = (root: Element, name: string) =>
		all.filter((el) => el.localName === name && root.contains(el));
	const ncxList = all.find((el) => el.localName === "pageList");
	if (ncxList) {
		for (const target of inside(ncxList, "pageTarget")) {
			const label = text(inside(target, "text")[0]);
			const href = inside(target, "content")[0]?.getAttribute("src");
			if (href && label) out.push({ href, page: label });
		}
		return out;
	}
	const nav = all.find(
		(el) =>
			el.localName === "nav" &&
			(
				el.getAttribute("epub:type") ??
				el.getAttributeNS("http://www.idpf.org/2007/ops", "type") ??
				""
			)
				.split(/\s+/)
				.includes("page-list"),
	);
	if (!nav) return out;
	for (const a of inside(nav, "a")) {
		const href = a.getAttribute("href");
		const label = text(a);
		if (href && label) out.push({ href, page: label });
	}
	return out;
}

async function convertStyled(
	source: string,
	url: string,
	path: string,
	read: ReadArchiveText,
	ctx: ParseContext,
): Promise<ConvertedSection> {
	const parsed = parseSection(source, ctx.domParser);
	await sanitizeSection(parsed, url, read);
	const loaded = await loadStyled(ctx.host, parsed, path);
	try {
		return convertSection(loaded.body, loaded.styleOf, {
			sectionPath: path,
			beforeElement: () => ctx.deadline.check(),
		});
	} finally {
		loaded.dispose();
	}
}

const PLAIN_BREAK_TAGS = new Set([
	"address",
	"article",
	"aside",
	"blockquote",
	"br",
	"dd",
	"div",
	"dl",
	"dt",
	"figcaption",
	"figure",
	"footer",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hr",
	"li",
	"nav",
	"ol",
	"p",
	"pre",
	"section",
	"table",
	"td",
	"th",
	"tr",
	"ul",
]);
const PLAIN_SKIP_TAGS = new Set(["head", "script", "style", "template"]);

/**
 * A section the styled pass fails on keeps its text as plain paragraphs, so
 * one bad file never takes words out of the book.
 */
function plainSection(source: string, domParser: DomParserLike): ConvertedSection {
	const doc = domParser.parseFromString(source, "text/html");
	let raw = "";
	const walk = (node: Node) => {
		if (node.nodeType === 3) {
			raw += node.nodeValue ?? "";
			return;
		}
		if (node.nodeType !== 1) return;
		const tag = (node as Element).localName.toLowerCase();
		if (PLAIN_SKIP_TAGS.has(tag)) return;
		const breaks = PLAIN_BREAK_TAGS.has(tag);
		if (breaks) raw += "\n\n";
		for (const child of Array.from(node.childNodes)) walk(child);
		if (breaks) raw += "\n\n";
	};
	walk(doc.body ?? doc.documentElement);
	const paragraphs = raw
		.split(/\n{2,}/)
		.map((p) => storableText(p.replace(/\s+/g, " ").trim()))
		.filter(Boolean);
	let text = "";
	const blocks: Block[] = [];
	for (const p of paragraphs) {
		if (text) text += "\n\n";
		const start = text.length;
		text += p;
		blocks.push({ kind: "paragraph", start: textOffset(start), end: textOffset(text.length) });
	}
	return {
		text,
		blocks,
		marks: [],
		headings: [],
		images: [],
		pageBreaks: [],
		internalLinks: [],
		anchors: new Map(),
		unknownElements: new Map(),
		droppedLinks: 0,
	};
}

/**
 * A fixed-layout EPUB imports as a page book read from its kept file, like a
 * comic: picture pages as images, text pages laid out. One with a page that
 * cannot be read is refused with `EPUB_FIXED_LAYOUT`.
 */
async function fixedLayoutPages(
	book: EpubBook,
	fileName: string,
	bytes: ArrayBuffer,
	ctx: ParseContext,
): Promise<BookPayload> {
	const pages = await openFixedLayoutArchive(bytesSource(bytes), ctx.domParser, ctx.deadline);
	const fallback = readEpubMetadata(book, fileName);
	const { seriesName, seriesIndex } = await readEpubSeries(book);
	const coverImage =
		(await extractCover(book)) ??
		(pages.textPages.has(0) ? await textPageCover(pages) : await renderComicCover(pages));
	return {
		content: "",
		title: pages.metadata.title ?? fallback.title,
		author: pages.metadata.creator ?? fallback.author,
		coverImage,
		chapters: null,
		language: pages.metadata.language ?? fallback.language,
		seriesName,
		seriesIndex,
		fileFormat: "epub",
		importReport: emptyImportReport(),
		original: { bytes, extension: "epub" },
		pageCount: pages.pages.length,
		pageDirection: pages.direction === "rtl" ? "rtl" : null,
	};
}

async function textPageCover(pages: FixedLayoutArchive): Promise<string | null> {
	const size = pages.textPages.get(0);
	if (!size) return null;
	const html = await pages.pageHtml(0).catch(() => null);
	return html ? renderTextPageCover(html, size) : null;
}

async function parseBook(
	book: EpubBook,
	fileName: string,
	bytes: ArrayBuffer,
	onProgress: ((pct: number) => void) | undefined,
	ctx: ParseContext,
): Promise<BookPayload> {
	const read = archiveReader(book);
	const [opf, apple] = await readFixedLayoutInputs(book, read);
	if (opf !== null && isFixedLayoutPackage(opf, apple))
		return fixedLayoutPages(book, fileName, bytes, ctx);

	const { title, author, language } = readEpubMetadata(book, fileName);
	const { seriesName, seriesIndex } = await readEpubSeries(book);
	const coverImage = await extractCover(book);

	const opfDir = packageDir(book);
	const navigation = await book.loaded.navigation;
	const navRel = book.packaging?.navPath || book.packaging?.ncxPath || "";
	const navPath = safeDecode(`${opfDir}${navRel}`);
	const toc = tocTargets(navigation?.toc ?? [], navPath, 0, []);
	const navSource = navRel ? await read(navPath) : null;
	const pageList = navSource ? readPageList(navSource, ctx.domParser) : [];

	let spineLength = (book.spine as unknown as { length?: number }).length ?? 0;
	if (spineLength === 0) book.spine.each(() => void spineLength++);

	const imageStore = new ImageStore(book, ctx.prepare, true, BLOB_IMAGE_LIMITS);
	const report = emptyImportReport();
	const sections: SectionResult[] = [];
	for (let i = 0; i < spineLength; i++) {
		ctx.deadline.check();
		const section = book.spine.get(i);
		try {
			if (!section?.url) continue;
			const size = zipEntryUncompressedSize(book, section.url);
			if (size !== null && size > MAX_TEXT_ENTRY_BYTES)
				throw new ImportLimitError("IMPORT_TOO_LARGE");
			const source = await read(section.url);
			if (source === null) {
				console.warn(
					`[book-import/epub-format] spine[${i}] (${section.href}) is missing; skipping`,
				);
				report.sectionsSkipped++;
				continue;
			}
			const path = safeDecode(section.url);
			let converted: ConvertedSection;
			try {
				converted = await convertStyled(source, section.url, path, read, ctx);
			} catch (err) {
				if (err instanceof StyleFailedError || err instanceof ImportLimitError) throw err;
				console.warn(`[book-import/epub-format] spine[${i}] (${section.href}) kept unstyled:`, err);
				converted = plainSection(source, ctx.domParser);
				report.structuresDropped++;
			}
			countUnknownElements(report, converted.unknownElements);
			report.linksDropped += converted.droppedLinks;
			const images: SectionResult["images"] = [];
			for (const image of converted.images) {
				if (!image.src || EXTERNAL_SRC_RE.test(image.src)) {
					report.imagesDropped++;
					continue;
				}
				ctx.deadline.check();
				const key = resolveArchivePath(section.url, image.src);
				if ((await imageStore.load(key)) || imageStore.isTooLarge(key)) {
					images.push({
						at: image.at,
						key,
						alt: storableText(image.alt).slice(0, MARKUP_LIMITS.imageAltChars),
					});
				}
			}
			sections.push({ path, converted, images });
		} catch (err) {
			if (err instanceof StyleFailedError || err instanceof ImportLimitError) throw err;
			console.warn(`[book-import/epub-format] skipped spine[${i}] (${section?.href ?? "?"}):`, err);
			report.sectionsSkipped++;
		} finally {
			section?.unload?.();
		}
		onProgress?.(Math.round(((i + 1) / spineLength) * 100));
		await yieldToUi();
	}

	const assembled = assemble(sections, toc, pageList, navPath);
	if (assembled.markup) sizeFigures(assembled.markup, (key) => imageStore.sizeOf(key));
	const legacy = legacyColumns(assembled.text, assembled.markup);
	const images = imageStore.list();
	report.imagesDropped += imageStore.dropped + assembled.imagesDropped;
	report.imagesScaled += imageStore.scaled;
	report.structuresDropped += assembled.structuresDropped;
	return {
		content: assembled.text,
		title,
		author: author ?? null,
		coverImage,
		chapters: legacy.chapters,
		linkRanges: legacy.linkRanges.length > 0 ? legacy.linkRanges : null,
		language,
		images: images.length > 0 ? images : null,
		imageAnchors: legacy.imageAnchors.length > 0 ? legacy.imageAnchors : null,
		seriesName,
		seriesIndex,
		fileFormat: "epub",
		markup: assembled.markup,
		importReport: report,
		original: { bytes, extension: "epub" },
	};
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
