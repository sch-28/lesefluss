import { BOOK_SERIES_NAME_MAX } from "@lesefluss/core";
import { bytesSource, type ComicArchive, openComicArchive } from "../comic/archive";
import type { ComicInfo } from "../comic/comic-info";
import { isDecodable, pageImageOf } from "../comic/page-image";
import { emptyImportReport } from "../import-report";
import type { PdfByteSource } from "../pdf/range";
import type { BookPayload, BookProbeOptions, DomParserLike, Parser } from "../types";
import { COVER_MAX_SIDE, coverDataUrl, encodeCover } from "../utils/cover-image";
import { titleFromFileName } from "../utils/file-format";
import { fitWithin } from "../utils/image-analysis";
import { assertFile, type FileInput } from "../utils/raw-input";
import { canParseCbz } from "./matchers";

/**
 * A CBZ comic imports as a page book: its pages are the archive's images, and
 * it is read from its kept file like a scanned PDF. Nothing is unpacked at
 * import beyond ComicInfo.xml and the cover.
 */
export const cbzParser: Parser = {
	id: "cbz",
	canParse: canParseCbz,
	async parse(input, onProgress, options): Promise<BookPayload> {
		assertFile(input);
		const comic = await openComicArchive(sourceOf(input), domParserOf(options?.domParser), {
			streamed: options?.streamed,
		});
		const meta = comicMeta(comic.info, input.fileName);
		const coverImage = await renderComicCover(comic);
		onProgress?.(100);
		return {
			content: "",
			...meta,
			coverImage,
			chapters: null,
			fileFormat: "cbz",
			original: input.kind === "bytes" ? { bytes: input.bytes, extension: "cbz" } : null,
			importReport: emptyImportReport(),
			pageCount: comic.pages.length,
			pageDirection: comic.info?.isRightToLeft ? "rtl" : null,
		};
	},
};

function sourceOf(input: FileInput): PdfByteSource {
	return input.kind === "bytes" ? bytesSource(input.bytes) : input.source;
}

const domParserOf = (factory: BookProbeOptions["domParser"]): DomParserLike | undefined =>
	factory?.();

type ComicMeta = Pick<
	BookPayload,
	"title" | "author" | "seriesName" | "seriesIndex" | "seriesVolume" | "description"
>;

function comicMeta(info: ComicInfo | null, fileName: string): ComicMeta {
	// Capped as the sync schema caps it: one over-long series name refuses the whole push.
	const series = info?.series?.replace(/\s+/g, " ").slice(0, BOOK_SERIES_NAME_MAX).trim() || null;
	const numbered = series && info?.number != null ? `${series} ${info.number}` : series;
	return {
		title: info?.title ?? numbered ?? titleFromFileName(fileName),
		author: info?.writer ?? null,
		seriesName: series,
		seriesIndex: series ? (info?.number ?? null) : null,
		seriesVolume: series ? (info?.volume ?? null) : null,
		description: info?.summary ?? null,
	};
}

/** Title and author for a folder scan; the cover is left for the import, as for a PDF. */
export async function probeCbz(
	bytes: ArrayBuffer,
	fileName: string,
	options?: BookProbeOptions,
): Promise<{ title: string; author: string | null }> {
	const comic = await openComicArchive(bytesSource(bytes), domParserOf(options?.domParser));
	const { title, author } = comicMeta(comic.info, fileName);
	return { title, author: author ?? null };
}

/**
 * The page ComicInfo marks as the front cover, else the first, decoded smaller
 * than the cover is stored. A cover is cosmetic: any failure leaves none.
 */
export async function renderComicCover(comic: ComicArchive): Promise<string | null> {
	if (typeof createImageBitmap !== "function") return null;
	const index = comic.coverIndex ?? 0;
	let bitmap: ImageBitmap | null = null;
	try {
		const bytes = await comic.readPage(index);
		const image = pageImageOf(bytes);
		if (!image || !isDecodable(image.size)) return null;
		const size = fitWithin(image.size, COVER_MAX_SIDE);
		bitmap = await createImageBitmap(
			new Blob([bytes as Uint8Array<ArrayBuffer>], { type: image.type }),
			{
				resizeWidth: size.width,
				resizeHeight: size.height,
				resizeQuality: "high",
			},
		);
		const encoded = await encodeCover(bitmap, size);
		return encoded ? coverDataUrl(encoded) : null;
	} catch {
		return null;
	} finally {
		bitmap?.close();
	}
}
