import {
	type Block,
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	checkBookMarkup,
	type Heading,
	type ImageAnchor,
	MARKUP_LIMITS,
	type Mark,
	type MarkupChapter,
	type PageBreak,
	parseBookMarkup,
	serializeBookMarkup,
	storableText,
	textOffset,
} from "@lesefluss/core";
import type { Book as EpubBook } from "epubjs";
import type { NavItem } from "epubjs/types/navigation";
import {
	type ConvertedSection,
	convertSection,
	resolveHref,
	shiftBlocks,
	shiftMark,
} from "../convert/convert";
import {
	elementsOf,
	parseSection,
	type ReadArchiveText,
	sanitizeSection,
} from "../convert/sanitize";
import { declaredSectionHost, type LoadedSection, type SectionHost } from "../convert/section-host";
import type {
	BookPayload,
	Chapter,
	DomParserLike,
	ImportImageAnchor,
	ImportLink,
	Parser,
	PrepareImage,
} from "../types";
import { prepareImage } from "../utils/image-analysis";
import { assertBytes } from "../utils/raw-input";
import {
	extractCover,
	ImageStore,
	MAX_IMAGE_ANCHORS_PER_BOOK,
	openEpubBook,
	readEpubMetadata,
	readEpubSeries,
	resolveArchivePath,
	zipEntryUncompressedSize,
} from "./epub";
import { canParseEpub } from "./matchers";

/** A stylesheet or section bigger than this when inflated is not read. */
const MAX_TEXT_ENTRY_BYTES = 32 * 1024 * 1024;
const EXTERNAL_SRC_RE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * The book-format EPUB importer: canonical text plus blocks and marks (book
 * format v1), with headings out of band. Client only; opted into through
 * `ImportPipelineOptions.epubFormat` (see `pickParser`). Refuses fixed-layout
 * books with `EPUB_FIXED_LAYOUT`, and throws `EPUB_STYLE_FAILED` when the
 * section host fails a section twice.
 */
export const epubFormatParser: Parser = {
	id: "epub-format",
	canParse: canParseEpub,
	async parse(input, onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		const book = await openEpubBook(input.bytes);
		try {
			return await parseBook(book, input.fileName, input.bytes, onProgress, {
				host: options?.epubFormat?.createSectionHost?.() ?? declaredSectionHost,
				domParser: options?.domParser?.() ?? new DOMParser(),
				prepare: options?.prepareImage ?? prepareImage,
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
}

interface SectionResult {
	path: string;
	converted: ConvertedSection;
	images: { at: number; key: string; alt: string }[];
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

interface TocTarget {
	title: string;
	level: number;
	path: string;
	fragment: string;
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

export interface PageListEntry {
	href: string;
	page: string;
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

async function parseBook(
	book: EpubBook,
	fileName: string,
	bytes: ArrayBuffer,
	onProgress: ((pct: number) => void) | undefined,
	ctx: ParseContext,
): Promise<BookPayload> {
	const read = archiveReader(book);
	const [opf, apple] = await readFixedLayoutInputs(book, read);
	if (opf !== null && isFixedLayoutPackage(opf, apple)) throw new Error("EPUB_FIXED_LAYOUT");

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

	const imageStore = new ImageStore(book, ctx.prepare);
	const sections: SectionResult[] = [];
	for (let i = 0; i < spineLength; i++) {
		const section = book.spine.get(i);
		try {
			if (!section?.url) continue;
			const source = await read(section.url);
			if (source === null) {
				console.warn(
					`[book-import/epub-format] spine[${i}] (${section.href}) is missing; skipping`,
				);
				continue;
			}
			const parsed = parseSection(source, ctx.domParser);
			await sanitizeSection(parsed, section.url, read);
			const path = safeDecode(section.url);
			const loaded = await loadStyled(ctx.host, parsed, path);
			let converted: ConvertedSection;
			try {
				converted = convertSection(loaded.body, loaded.styleOf, { sectionPath: path });
			} finally {
				loaded.dispose();
			}
			const images: SectionResult["images"] = [];
			for (const image of converted.images) {
				if (!image.src || EXTERNAL_SRC_RE.test(image.src)) continue;
				const key = resolveArchivePath(section.url, image.src);
				if (await imageStore.load(key)) {
					images.push({
						at: image.at,
						key,
						alt: storableText(image.alt).slice(0, MARKUP_LIMITS.imageAltChars),
					});
				}
			}
			sections.push({ path, converted, images });
		} catch (err) {
			if (err instanceof StyleFailedError) throw err;
			console.warn(`[book-import/epub-format] skipped spine[${i}] (${section?.href ?? "?"}):`, err);
		} finally {
			section?.unload?.();
		}
		onProgress?.(Math.round(((i + 1) / spineLength) * 100));
		await yieldToUi();
	}

	const assembled = assemble(sections, toc, pageList, navPath);
	const legacy = legacyColumns(assembled.text, assembled.markup);
	const images = imageStore.list();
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
		original: { bytes, extension: "epub" },
	};
}

/** Joins sections with a blank line and resolves everything that points across them. */
export function assemble(
	sections: readonly SectionResult[],
	toc: readonly TocTarget[],
	pageList: readonly PageListEntry[],
	navPath: string,
): { text: string; markup: BookMarkup } {
	let text = "";
	const blocks: Block[] = [];
	const marks: Mark[] = [];
	const headings: Heading[] = [];
	const imageAnchors: ImageAnchor[] = [];
	const pageBreaks: PageBreak[] = [];
	/** Section path to its start; an empty section starts where the next one with text does. */
	const starts = new Map<string, number>();
	const anchorsOf = new Map<string, Map<string, number>>();
	let waitingPaths: string[] = [];
	let waitingImages: { key: string; alt: string }[] = [];
	const links: { start: number; end: number; path: string; fragment: string }[] = [];

	for (const { path, converted, images } of sections) {
		if (converted.text.length === 0) {
			waitingPaths.push(path);
			waitingImages.push(...images);
			continue;
		}
		if (text.length > 0) text += "\n\n";
		const base = text.length;
		for (const waiting of waitingPaths) if (!starts.has(waiting)) starts.set(waiting, base);
		waitingPaths = [];
		for (const image of waitingImages)
			imageAnchors.push({ at: textOffset(base), image: image.key, alt: image.alt });
		waitingImages = [];
		if (!starts.has(path)) starts.set(path, base);
		const anchors = new Map<string, number>();
		for (const [id, at] of converted.anchors) anchors.set(id, base + Math.max(0, at));
		if (!anchorsOf.has(path)) anchorsOf.set(path, anchors);

		blocks.push(...shiftBlocks(converted.blocks, base));
		for (const mark of converted.marks) marks.push(shiftMark(mark, base));
		for (const h of converted.headings) {
			headings.push({ ...h, start: textOffset(h.start + base), end: textOffset(h.end + base) });
		}
		for (const image of images)
			imageAnchors.push({ at: textOffset(image.at + base), image: image.key, alt: image.alt });
		for (const pb of converted.pageBreaks)
			pageBreaks.push({ at: textOffset(pb.at + base), label: pb.label });
		for (const link of converted.internalLinks) {
			links.push({ ...link, start: link.start + base, end: link.end + base });
		}
		text += converted.text;
	}
	for (const waiting of waitingPaths) if (!starts.has(waiting)) starts.set(waiting, text.length);
	for (const image of waitingImages)
		imageAnchors.push({ at: textOffset(text.length), image: image.key, alt: image.alt });

	const target = (path: string, fragment: string): number | null => {
		const start = starts.get(path);
		if (start === undefined) return null;
		if (!fragment) return start;
		return anchorsOf.get(path)?.get(fragment) ?? start;
	};

	for (const link of links) {
		const at = target(link.path, link.fragment);
		if (at !== null)
			marks.push({
				type: "internalLink",
				start: textOffset(link.start),
				end: textOffset(link.end),
				target: textOffset(at),
			});
	}

	const chapters: MarkupChapter[] = [];
	const chapterStarts = new Set<number>();
	for (const entry of toc) {
		const at = target(entry.path, entry.fragment);
		if (at === null || chapterStarts.has(at)) continue;
		chapterStarts.add(at);
		chapters.push({
			title: entry.title,
			start: textOffset(at),
			...(entry.level > 0 && { level: entry.level }),
		});
	}
	chapters.sort((a, b) => a.start - b.start);

	// The page list usually points at the inline markers already read; either one names a page once.
	const breakAt = new Set(pageBreaks.map((pb) => pb.at as number));
	const labels = new Set(pageBreaks.map((pb) => pb.label));
	for (const page of pageList) {
		const label = page.page.slice(0, MARKUP_LIMITS.pageLabelChars);
		const resolved = resolveHref(navPath, page.href);
		if (!resolved || !("path" in resolved) || labels.has(label)) continue;
		const at = target(resolved.path, resolved.fragment);
		if (at === null || breakAt.has(at)) continue;
		breakAt.add(at);
		labels.add(label);
		pageBreaks.push({ at: textOffset(at), label });
	}
	pageBreaks.sort((a, b) => a.at - b.at);

	if (imageAnchors.length > MAX_IMAGE_ANCHORS_PER_BOOK)
		imageAnchors.length = MAX_IMAGE_ANCHORS_PER_BOOK;
	marks.sort((a, b) => a.start - b.start || b.end - a.end);

	const markup: BookMarkup = {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks,
		marks,
		headings,
		chapters,
		imageAnchors,
		pageBreaks,
	};
	const check = checkBookMarkup(markup, text);
	if (check.ok) return { text, markup: check.markup };
	console.warn(
		`[book-import/epub-format] markup failed its check (${check.reason}); keeping what a reader can place`,
	);
	return { text, markup: parseBookMarkup(serializeBookMarkup(markup), text) ?? emptyMarkup() };
}

function emptyMarkup(): BookMarkup {
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: [],
		marks: [],
		headings: [],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
	};
}

/** UTF-8 byte offsets of UTF-16 offsets, in one pass over the text. */
function byteOffsets(text: string, offsets: readonly number[]): Map<number, number> {
	const sorted = [...new Set(offsets)].sort((a, b) => a - b);
	const out = new Map<number, number>();
	let bytes = 0;
	let unit = 0;
	for (const target of sorted) {
		while (unit < target && unit < text.length) {
			const code = text.charCodeAt(unit);
			if (code < 0x80) bytes += 1;
			else if (code < 0x800) bytes += 2;
			else if (code >= 0xd800 && code <= 0xdbff) {
				bytes += 4;
				unit++;
			} else bytes += 3;
			unit++;
		}
		out.set(target, bytes);
	}
	return out;
}

/** The pre-markup columns the legacy reader and the word index still read. */
function legacyColumns(
	text: string,
	markup: BookMarkup,
): { chapters: Chapter[]; linkRanges: ImportLink[]; imageAnchors: ImportImageAnchor[] } {
	const links = markup.marks.filter((m): m is Extract<Mark, { type: "link" }> => m.type === "link");
	const bytes = byteOffsets(text, [
		...markup.chapters.map((c) => c.start),
		...links.flatMap((l) => [l.start, l.end]),
		...markup.imageAnchors.map((a) => a.at),
	]);
	const at = (offset: number) => bytes.get(offset) ?? 0;
	return {
		chapters: markup.chapters.map((c) => ({
			title: c.title,
			startByte: at(c.start),
			...(c.level && { level: c.level }),
		})),
		linkRanges: links.map((l) => ({ href: l.href, startByte: at(l.start), endByte: at(l.end) })),
		imageAnchors: markup.imageAnchors.map((a) => ({
			key: a.image,
			alt: a.alt ?? "",
			startByte: at(a.at),
		})),
	};
}
