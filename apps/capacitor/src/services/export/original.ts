import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { IS_WEB } from "../../utils/platform";
import type { Book } from "../db/schema";
import { getDesktopBridge } from "../desktop";
import { nameOfPath } from "../originals/paths";
import { webOriginalFile } from "../originals/web";
import { downloadBlob } from "./index";

/** "missing" when this device holds no copy of the book's file. */
export type OriginalExport = "exported" | "dismissed" | "missing";

const MIMES: Record<string, string> = {
	pdf: "application/pdf",
	cbz: "application/vnd.comicbook+zip",
	epub: "application/epub+zip",
};

export function exportName(book: Pick<Book, "title">, extension: string): string {
	const title = book.title
		.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
		.trim()
		.slice(0, 120);
	return `${title || "book"}.${extension}`;
}

/**
 * The book's original file as it was imported, never read whole: the desktop copies
 * it where the user saves it, the web hands the OPFS file to a download, Android
 * copies it natively under the book's title and shares that.
 */
export async function exportOriginal(
	book: Pick<Book, "title" | "filePath" | "fileFormat">,
): Promise<OriginalExport> {
	const { filePath } = book;
	if (!filePath) return "missing";
	const extension = /\.([a-z0-9]{1,8})$/i.exec(filePath)?.[1]?.toLowerCase() ?? book.fileFormat;
	const name = exportName(book, extension);
	const desktop = getDesktopBridge();
	if (desktop) {
		const stored = nameOfPath(filePath);
		if (!stored || !(await desktop.originals.has(stored).catch(() => false))) return "missing";
		return desktop.originals.exportFile(stored, name);
	}
	if (IS_WEB) {
		const stored = nameOfPath(filePath);
		const file = stored ? await webOriginalFile(stored).catch(() => null) : null;
		if (!file) return "missing";
		const mime = MIMES[extension] ?? "application/octet-stream";
		downloadBlob(new Blob([file], { type: mime }), name, mime);
		return "exported";
	}
	const isStored = await Filesystem.stat({ path: filePath, directory: Directory.Data }).then(
		() => true,
		() => false,
	);
	if (!isStored) return "missing";
	const target = { path: name, directory: Directory.Cache };
	await Filesystem.deleteFile(target).catch(() => undefined);
	await Filesystem.copy({
		from: filePath,
		directory: Directory.Data,
		to: name,
		toDirectory: Directory.Cache,
	});
	const { uri } = await Filesystem.getUri(target);
	try {
		await Share.share({ files: [uri], dialogTitle: "Export file" });
		return "exported";
	} catch (err) {
		if (err instanceof Error && /cancel/i.test(err.message)) return "dismissed";
		throw err;
	}
}
