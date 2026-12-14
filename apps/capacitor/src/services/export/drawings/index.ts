import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { openComicArchive } from "@lesefluss/book-import/comic/archive";
import { toast } from "@/components/toast";
import { getPageMarksByBook } from "@/services/db/queries/page-marks";
import type { Book } from "@/services/db/schema";
import { openOriginal } from "@/services/originals";
import { holdOriginal } from "@/services/originals/locks";
import type { ByteSource } from "@/services/originals/paths";
import { parseMarkShape } from "@/services/page-marks/mark-model";
import { IS_WEB } from "@/utils/platform";
import { downloadBlob } from "../index";
import { exportName } from "../original";
import type { MarkOnPage } from "./writer";

/** How an export ended; every outcome but "exported" shared nothing. */
export type DrawingsExport =
	| "exported"
	| "dismissed"
	| "missing"
	| "no-marks"
	| "unsupported"
	| "too-large"
	| "encrypted"
	| "fonts-offline";

/** The largest original (and written copy) this exports: the whole file and its copy sit in memory. */
export const EXPORT_MAX_BYTES = 100 * 1024 * 1024;
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
// A multiple of 3, so each piece's base64 joins the next without padding between them.
const WRITE_CHUNK_BYTES = 3 * 1024 * 1024;
const PDF_MIME = "application/pdf";

type DrawingsFormat = "pdf" | "cbz";

function drawingsFormatOf(filePath: string | null): DrawingsFormat | null {
	const format = filePath ? /\.([a-z0-9]{1,8})$/i.exec(filePath)?.[1]?.toLowerCase() : undefined;
	return format === "pdf" || format === "cbz" ? format : null;
}

export const canExportWithDrawings = (book: Pick<Book, "filePath">) =>
	drawingsFormatOf(book.filePath) !== null;

/**
 * A new PDF of the book's own file with its live marks drawn in, shared (Android) or
 * downloaded (web, desktop). The kept original is read, never changed. Nothing is
 * shared unless the whole PDF was written.
 */
export async function exportWithDrawings(
	book: Pick<Book, "id" | "title" | "filePath">,
): Promise<DrawingsExport> {
	const { filePath } = book;
	if (!filePath) return "missing";
	const format = drawingsFormatOf(filePath);
	if (!format) return "unsupported";
	const marks = (await getPageMarksByBook(book.id)).flatMap((row): MarkOnPage[] => {
		const shape = parseMarkShape(row);
		return shape ? [{ page: row.page, shape }] : [];
	});
	if (marks.length === 0) return "no-marks";

	const release = holdOriginal(filePath);
	try {
		const source = await openOriginal(filePath).catch(() => null);
		if (!source) return "missing";
		if (source.size > EXPORT_MAX_BYTES) return "too-large";
		const written = await writtenPdf(format, source, marks);
		if (typeof written === "string") return written;
		if (written.byteLength > EXPORT_MAX_BYTES * 1.5) return "too-large";
		return await deliver(written, drawingsName(book));
	} finally {
		release();
	}
}

// Its own name, so it never takes the place of the original's shared copy in the cache.
const drawingsName = (book: Pick<Book, "title">) =>
	exportName({ title: `${book.title.slice(0, 100)} with drawings` }, "pdf");

const TOO_LARGE_ERRORS = new Set(["IMPORT_TOO_LARGE", "COMIC_PAGE_TOO_LARGE"]);

async function writtenPdf(
	format: DrawingsFormat,
	source: ByteSource,
	marks: readonly MarkOnPage[],
): Promise<Uint8Array | DrawingsExport> {
	const writer = await import("./writer");
	const { FontUnavailableError } = await import("./fonts");
	try {
		if (format === "pdf") return await writer.pdfWithMarks(await readWhole(source), marks);
		const comic = await openComicArchive(source);
		const pages = { count: comic.pages.length, read: (index: number) => comic.readPage(index) };
		return await writer.comicWithMarks(pages, marks, canvasJpeg, undefined, EXPORT_MAX_BYTES * 1.5);
	} catch (err) {
		if (err instanceof writer.ExportRefusedError) return "encrypted";
		if (err instanceof FontUnavailableError) return "fonts-offline";
		if (err instanceof Error && err.message === "COMIC_ENCRYPTED") return "encrypted";
		if (err instanceof Error && TOO_LARGE_ERRORS.has(err.message)) return "too-large";
		throw err;
	}
}

async function readWhole(source: ByteSource): Promise<Uint8Array> {
	const bytes = new Uint8Array(source.size);
	for (let offset = 0; offset < source.size; offset += READ_CHUNK_BYTES) {
		const length = Math.min(READ_CHUNK_BYTES, source.size - offset);
		bytes.set(await source.read(offset, length), offset);
	}
	return bytes;
}

/** A comic page the PDF cannot hold as it is (a turned JPEG, GIF, WebP) drawn upright onto white. */
async function canvasJpeg(bytes: Uint8Array, type: string): Promise<Uint8Array> {
	const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), {
		imageOrientation: "from-image",
	});
	try {
		const canvas = document.createElement("canvas");
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("NO_CANVAS");
		context.fillStyle = "white";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0);
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, "image/jpeg", 0.92),
		);
		if (!blob) throw new Error("NO_JPEG");
		return new Uint8Array(await blob.arrayBuffer());
	} finally {
		bitmap.close();
	}
}

async function deliver(bytes: Uint8Array, name: string): Promise<DrawingsExport> {
	if (IS_WEB) {
		downloadBlob(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: PDF_MIME }), name, PDF_MIME);
		return "exported";
	}
	const target = { path: name, directory: Directory.Cache };
	await Filesystem.deleteFile(target).catch(() => undefined);
	try {
		for (let offset = 0; offset < bytes.byteLength; offset += WRITE_CHUNK_BYTES) {
			const data = base64Of(bytes.subarray(offset, offset + WRITE_CHUNK_BYTES));
			if (offset === 0) await Filesystem.writeFile({ ...target, data });
			else await Filesystem.appendFile({ ...target, data });
		}
	} catch (err) {
		await Filesystem.deleteFile(target).catch(() => undefined);
		throw err;
	}
	const { uri } = await Filesystem.getUri(target);
	try {
		await Share.share({ files: [uri], dialogTitle: "Export with drawings" });
		return "exported";
	} catch (err) {
		if (err instanceof Error && /cancel/i.test(err.message)) return "dismissed";
		throw err;
	}
}

function base64Of(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

const NOTICES: Partial<Record<DrawingsExport, string>> = {
	missing: "This file isn't on this device",
	"no-marks": "This book has no drawings to export",
	unsupported: "Only PDFs and CBZ comics can be exported with drawings",
};

const FAILURES: Partial<Record<DrawingsExport, string>> = {
	"too-large": "This file or one of its pages is too large to export with drawings",
	encrypted: "This file is protected, so the drawings can't be written into it",
	"fonts-offline": "Couldn't download the font for a note. Connect to the internet and try again",
};

/** The export with its progress and outcome as toasts; the app keeps working whatever happens. */
// Two runs for one book would write the same cache file on Android, and one could share the other's half.
const exporting = new Set<string>();

export async function exportWithDrawingsToasted(book: Pick<Book, "id" | "title" | "filePath">) {
	if (exporting.has(book.id)) return;
	exporting.add(book.id);
	const id = `export-drawings-${book.id}`;
	toast.loading("Exporting with drawings…", { id });
	try {
		const result = await exportWithDrawings(book);
		const notice = NOTICES[result];
		const failure = FAILURES[result];
		if (notice) toast.info(notice, { id });
		else if (failure) toast.error(failure, { id });
		else if (result === "exported" && IS_WEB) toast.success("Exported with drawings", { id });
		else toast.dismiss(id);
	} catch {
		toast.error("Couldn't export the file", { id });
	} finally {
		exporting.delete(book.id);
	}
}
