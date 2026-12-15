import { convertDocument, documentPayload } from "../../convert/document";
import { blobToDataUrl, type ImageSource, ImageStore } from "../../convert/image-store";
import type { BookPayload, DomParserLike, Parser, PrepareImage } from "../../types";
import { normalizeCover } from "../../utils/cover-image";
import { titleFromFileName } from "../../utils/file-format";
import {
	BLOB_IMAGE_LIMITS,
	MAX_IMAGE_BYTES,
	prepareImage,
	sniffImageType,
} from "../../utils/image-analysis";
import { ImportDeadline, ImportLimitError } from "../../utils/import-limits";
import { assertBytes } from "../../utils/raw-input";
import { canParseKfx, canParseMobi } from "../matchers";
import {
	type BookHtml,
	BREAK_ID,
	bytesOf,
	kf8Html,
	mobi6Html,
	resourceKey,
	type TocEntry,
} from "./markup";
import {
	type BookHeader,
	exthNumber,
	exthStrings,
	NULL_INDEX,
	readBookHeader,
	readPalmDb,
	readText,
} from "./records";

const EXTH_AUTHOR = 100;
const EXTH_KF8_BOUNDARY = 121;
const EXTH_TITLE = 503;
const EXTH_LANGUAGE = 524;
const EXTH_COVER = 201;
const BREAK_TITLE_CHARS = 60;

type MobiBook = {
	records: Uint8Array[];
	/** The header the text is read from: the KF8 part's in a combined file. */
	header: BookHeader;
	/** The first header, which carries the metadata in every layout. */
	meta: BookHeader;
	base: number;
	kf8: boolean;
	plainText: boolean;
};

/**
 * Opens a MOBI, AZW, AZW3 or PRC file. A combined file is read from its KF8
 * part; an encrypted one (`IMPORT_DRM`) and a KFX container (`IMPORT_KFX`)
 * are refused, anything else that is no readable Palm database as damaged.
 */
function openBook(bytes: ArrayBuffer): MobiBook {
	try {
		const { kind, records } = readPalmDb(new Uint8Array(bytes));
		const meta = readBookHeader(records[0]);
		// Only the encryption field marks DRM: EXTH 401/402/208 also appear on DRM-free store books.
		if (meta.encrypted) throw new Error("IMPORT_DRM");
		let header = meta;
		let base = 0;
		const boundary = exthNumber(meta, EXTH_KF8_BOUNDARY);
		if (meta.version < 8 && boundary !== null && boundary > 0 && boundary < records.length) {
			const kf8 = readBookHeader(records[boundary]);
			if (kf8.version >= 8) {
				if (kf8.encrypted) throw new Error("IMPORT_DRM");
				header = kf8;
				base = boundary;
			}
		}
		return {
			records,
			header,
			meta,
			base,
			kf8: header.version >= 8,
			plainText: kind === "palmdoc",
		};
	} catch (err) {
		throw known(err);
	}
}

const KNOWN = new Set([
	"IMPORT_DRM",
	"IMPORT_KFX",
	"IMPORT_DAMAGED",
	"IMPORT_TOO_LARGE",
	"IMPORT_TIMEOUT",
]);

/** A malformed file can make any read run off its records: that is a damaged file, not a crash. */
function known(err: unknown): Error {
	if (err instanceof ImportLimitError) return err;
	if (err instanceof Error && KNOWN.has(err.message)) return err;
	return new Error("IMPORT_DAMAGED");
}

/** The image records of a MOBI or AZW3, by the key its import anchored them under. */
export function mobiImageSource(bytes: ArrayBuffer): ImageSource {
	return images(openBook(bytes));
}

function images(book: MobiBook): ImageSource {
	const recordOf = (key: string) => {
		const index = /^lf-res-(\d+)$/.exec(key)?.[1];
		return index === undefined ? undefined : book.records[Number(index)];
	};
	return {
		declaredSize: (key) => recordOf(key)?.length ?? null,
		getBlob: async (key) => {
			const bytes = recordOf(key);
			const type = bytes ? sniffImageType(bytes) : null;
			return bytes && type ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type }) : null;
		},
	};
}

function metadata(book: MobiBook, fileName: string) {
	const authors = exthStrings(book.meta, EXTH_AUTHOR);
	return {
		title:
			exthStrings(book.meta, EXTH_TITLE)[0] ?? book.meta.fullName ?? titleFromFileName(fileName),
		author: authors.length > 0 ? authors.join(", ") : null,
		language: exthStrings(book.meta, EXTH_LANGUAGE)[0] ?? null,
	};
}

/** A cover is cosmetic: one that cannot be read leaves the book without it. */
async function coverOf(book: MobiBook): Promise<string | null> {
	const offset = exthNumber(book.meta, EXTH_COVER);
	if (offset === null || offset === NULL_INDEX || book.meta.firstResource === NULL_INDEX)
		return null;
	const source = images(book);
	const key = resourceKey(book.meta.firstResource + offset);
	try {
		if ((source.declaredSize(key) ?? 0) > MAX_IMAGE_BYTES) return null;
		const blob = await source.getBlob(key);
		return blob ? await blobToDataUrl(await normalizeCover(blob)) : null;
	} catch {
		return null;
	}
}

function bookHtml(book: MobiBook): BookHtml {
	const text = readText(book.records, book.base, book.header);
	return book.kf8
		? kf8Html(text, book.records, book.base, book.header, book.meta.firstResource)
		: mobi6Html(text, book.records, book.header, book.plainText);
}

/** The first words after each page break or part, when the book has no headings to name its chapters. */
function breakChapters(doc: Document): TocEntry[] {
	const markers = Array.from(doc.querySelectorAll(`a[id^="${BREAK_ID}"]`));
	const toc: TocEntry[] = [];
	for (const marker of markers) {
		const walker = doc.createTreeWalker(doc.body, 4);
		walker.currentNode = marker;
		let line = "";
		for (let node = walker.nextNode(); node && !line; node = walker.nextNode())
			line = (node.textContent ?? "").replace(/\s+/g, " ").trim();
		if (!line) continue;
		const title =
			line.length > BREAK_TITLE_CHARS ? `${line.slice(0, BREAK_TITLE_CHARS - 1)}…` : line;
		toc.push({ title, level: 1, id: marker.id });
	}
	return toc.length >= 2 ? toc : [];
}

type MobiContext = {
	fileName: string;
	original: { bytes: ArrayBuffer; extension: string };
	domParser: DomParserLike;
	prepare: PrepareImage;
	deadline: ImportDeadline;
};

async function parseMobi(book: MobiBook, ctx: MobiContext): Promise<BookPayload> {
	let built: BookHtml;
	let html: string;
	try {
		built = bookHtml(book);
		html = new TextDecoder(book.header.codec).decode(bytesOf(built.html));
	} catch (err) {
		throw known(err);
	}
	ctx.deadline.check();
	const doc = ctx.domParser.parseFromString(html, "text/html");
	const toc =
		built.toc.length > 0
			? built.toc
			: doc.querySelector("h1, h2, h3")
				? undefined
				: breakChapters(doc);
	const store = new ImageStore(images(book), ctx.prepare, true, BLOB_IMAGE_LIMITS);
	const converted = await convertDocument(
		{ doc, mime: "text/html" },
		{ toc, deadline: ctx.deadline, images: store },
	);
	return {
		...documentPayload(converted, {
			...metadata(book, ctx.fileName),
			coverImage: await coverOf(book),
			fileFormat: "mobi",
			original: ctx.original,
		}),
		images: converted.images.length > 0 ? converted.images : null,
		imageAnchors: converted.imageAnchors.length > 0 ? converted.imageAnchors : null,
	};
}

function extensionOf(fileName: string): string {
	return /\.(mobi|azw3|azw|prc)$/i.exec(fileName)?.[1].toLowerCase() ?? "mobi";
}

/**
 * The book-format importer for Kindle books without DRM: old MOBI (one HTML
 * stream), KF8 (AZW3) and combined files, read with our own Palm database
 * reader. Text expands within the import's text limit, whatever its records claim.
 */
export const mobiFormatParser: Parser = {
	id: "mobi-format",
	canParse: canParseMobi,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		const book = openBook(input.bytes);
		return parseMobi(book, {
			fileName: input.fileName,
			original: { bytes: input.bytes, extension: extensionOf(input.fileName) },
			domParser: options?.domParser?.() ?? new DOMParser(),
			prepare: options?.prepareImage ?? prepareImage,
			deadline: new ImportDeadline(options?.bookFormat?.now),
		});
	},
};

/** KFX has no open description: it is recognised by name only to say so. */
export const kfxFormatParser: Parser = {
	id: "kfx-format",
	canParse: canParseKfx,
	async parse(): Promise<BookPayload> {
		throw new Error("IMPORT_KFX");
	},
};

/** Title, author and cover for a folder scan, without reading the text; throws on a file `parse` would refuse. */
export async function probeMobi(
	bytes: ArrayBuffer,
	fileName: string,
): Promise<{ title: string; author: string | null; coverImage: string | null }> {
	const book = openBook(bytes);
	const { title, author } = metadata(book, fileName);
	return { title, author, coverImage: await coverOf(book) };
}
