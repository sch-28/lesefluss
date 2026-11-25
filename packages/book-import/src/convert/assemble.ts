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
	textOffset,
} from "@lesefluss/core";
import type { Chapter, ImportImageAnchor, ImportLink } from "../types";
import { MAX_IMAGE_ANCHORS_PER_BOOK } from "../utils/image-analysis";
import {
	type ConvertedSection,
	type PendingInternalLink,
	resolveHref,
	shiftBlocks,
	shiftMark,
} from "./convert";

export interface SectionResult {
	path: string;
	converted: ConvertedSection;
	images: { at: number; key: string; alt: string }[];
}

export interface TocTarget {
	title: string;
	level: number;
	path: string;
	fragment: string;
}

export interface PageListEntry {
	href: string;
	page: string;
}

/** Joins sections with a blank line and resolves everything that points across them. */
export function assemble(
	sections: readonly SectionResult[],
	toc: readonly TocTarget[],
	pageList: readonly PageListEntry[],
	navPath: string,
): Assembled {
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
	const links: PendingInternalLink[] = [];

	for (const { path, converted, images } of sections) {
		if (converted.text.length === 0) {
			waitingPaths.push(path);
			for (const image of images) waitingImages.push(image);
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

		for (const block of shiftBlocks(converted.blocks, base)) blocks.push(block);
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

	const footnotes = footnoteIds(blocks);
	for (const link of links) {
		if (link.noteId && footnotes.has(link.noteId)) {
			marks.push({
				type: "footnoteRef",
				start: textOffset(link.start),
				end: textOffset(link.end),
				id: link.noteId,
			});
			continue;
		}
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
	// A part page that holds only an image starts where its first chapter does; both stay listed.
	const seen = new Set<string>();
	for (const entry of toc) {
		const at = target(entry.path, entry.fragment);
		const key = `${at}\u0000${entry.title}`;
		if (at === null || seen.has(key)) continue;
		seen.add(key);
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

	const imagesDropped = Math.max(0, imageAnchors.length - MAX_IMAGE_ANCHORS_PER_BOOK);
	if (imagesDropped > 0) imageAnchors.length = MAX_IMAGE_ANCHORS_PER_BOOK;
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
	if (check.ok) return { text, markup: check.markup, imagesDropped, structuresDropped: 0 };
	console.warn(
		`[book-import/assemble] markup failed its check (${check.reason}); keeping what a reader can place`,
	);
	const kept = parseBookMarkup(serializeBookMarkup(markup), text) ?? emptyMarkup();
	return {
		text,
		markup: kept,
		imagesDropped,
		structuresDropped: Math.max(1, itemCount(markup) - itemCount(kept)),
	};
}

export interface Assembled {
	text: string;
	markup: BookMarkup;
	/** Image anchors past the per-book limit. */
	imagesDropped: number;
	/** Blocks, marks and the like the markup check removed. */
	structuresDropped: number;
}

function footnoteIds(blocks: readonly Block[]): Set<string> {
	const ids = new Set<string>();
	const visit = (list: readonly Block[]) => {
		for (const block of list) {
			if (block.kind === "footnote") ids.add(block.id);
			if ("children" in block && block.children) visit(block.children);
		}
	};
	visit(blocks);
	return ids;
}

function itemCount(markup: BookMarkup): number {
	return (
		markup.blocks.length +
		markup.marks.length +
		markup.headings.length +
		markup.chapters.length +
		markup.imageAnchors.length +
		markup.pageBreaks.length
	);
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
export function legacyColumns(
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
