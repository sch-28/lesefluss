import { Capacitor } from "@capacitor/core";
import { FilePicker } from "@capawesome/capacitor-file-picker";
import {
	ANDROID_ONLY_FILE_MIME_TYPES,
	BOOK_FILE_EXTENSIONS,
	BOOK_FILE_MIME_TYPES,
	GENERIC_RAR_MIME_TYPES,
} from "@lesefluss/book-import";
import { READING_LIST_MAX_BYTES } from "@lesefluss/book-import/reading-list/cbl";
import type { OriginalsBackend } from "../../originals/paths";
import {
	type ConvertedPart,
	type CopyOptions,
	convertCbrNative,
	copyFile,
	copyNative,
	type StreamedPart,
} from "../../originals/stream";
import { openWebFilePicker, pickOrCancel } from "./pick-dialog";
import type { PickedFileInfo } from "./plan-import";
import { readNativeFile, readWebFile } from "./read-file";

/** A picked file not read yet: small files are read whole, page files copied into the store. */
export type PickedFile = PickedFileInfo & {
	readWhole(): Promise<ArrayBuffer>;
	copyInto(backend: OriginalsBackend, options: CopyOptions): Promise<StreamedPart>;
	/** Android only: a RAR comic converted into a stored CBZ. Without it a CBR cannot be imported here. */
	convertCbr?(backend: OriginalsBackend, options: CopyOptions): Promise<ConvertedPart>;
};

/**
 * Open a file picker (native or web). Throws `Error("CANCELLED")` if the user
 * dismisses it, `Error("FILE_READ_FAILED")` if the file has no readable path.
 */
export async function pickFileFromPicker(): Promise<PickedFile> {
	if (Capacitor.isNativePlatform()) {
		const result = await pickOrCancel(() =>
			FilePicker.pickFiles({
				// The native picker filters by mime type, not by extension, so this
				// list cannot come from BOOK_FILE_EXTENSIONS.
				types: [
					"text/plain",
					"text/markdown",
					"application/epub+zip",
					"text/html",
					"application/pdf",
					"application/vnd.comicbook+zip",
					"application/x-cbz",
					...BOOK_FILE_MIME_TYPES.fb2,
					...BOOK_FILE_MIME_TYPES.docx,
					...BOOK_FILE_MIME_TYPES.mobi,
					...ANDROID_ONLY_FILE_MIME_TYPES,
					// Many file managers call a .cbz or .cbr a plain zip or rar; one not named so is refused by name.
					"application/zip",
					...GENERIC_RAR_MIME_TYPES,
					// What Android calls a file type it doesn't know, an FB2 most often.
					"application/octet-stream",
				],
				limit: 1,
			}),
		);
		if (!result.files || result.files.length === 0) throw new Error("CANCELLED");
		const file = result.files[0];
		const path = file.path;
		if (!path) throw new Error("FILE_READ_FAILED");
		return {
			name: file.name,
			mimeType: file.mimeType,
			size: file.size,
			readWhole: () => readNativeFile(path),
			copyInto: (backend, options) => copyNative(path, backend, options),
			convertCbr: (backend, options) => convertCbrNative(path, backend, options),
		};
	}

	const [file] = await openWebFilePicker((input) => {
		input.accept = [...BOOK_FILE_EXTENSIONS, "zip"].map((ext) => `.${ext}`).join(",");
	});
	return {
		name: file.name,
		size: file.size,
		readWhole: () => readWebFile(file),
		copyInto: (backend, options) => copyFile(file, backend, options),
	};
}

/**
 * Pick a .cbl reading list and read it. No MIME type names a .cbl, so the
 * native picker shows every file and the name decides. Throws `CANCELLED`,
 * `READING_LIST_NOT_CBL`, `READING_LIST_TOO_LARGE` or `FILE_READ_FAILED`.
 */
export async function pickReadingListFile(): Promise<{ name: string; bytes: Uint8Array }> {
	const picked = Capacitor.isNativePlatform() ? await pickNativeAny() : await pickWebCbl();
	if (!/\.cbl$/i.test(picked.name)) throw new Error("READING_LIST_NOT_CBL");
	if (picked.size > READING_LIST_MAX_BYTES) throw new Error("READING_LIST_TOO_LARGE");
	return { name: picked.name, bytes: new Uint8Array(await picked.read()) };
}

type PickedListFile = { name: string; size: number; read(): Promise<ArrayBuffer> };

async function pickNativeAny(): Promise<PickedListFile> {
	const result = await pickOrCancel(() => FilePicker.pickFiles({ types: ["*/*"], limit: 1 }));
	const file = result.files?.[0];
	if (!file) throw new Error("CANCELLED");
	const path = file.path;
	if (!path) throw new Error("FILE_READ_FAILED");
	return { name: file.name, size: file.size, read: () => readNativeFile(path) };
}

async function pickWebCbl(): Promise<PickedListFile> {
	const [file] = await openWebFilePicker((input) => {
		input.accept = ".cbl";
	});
	return { name: file.name, size: file.size, read: () => readWebFile(file) };
}
