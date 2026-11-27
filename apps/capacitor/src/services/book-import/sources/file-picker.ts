import { Capacitor } from "@capacitor/core";
import { FilePicker } from "@capawesome/capacitor-file-picker";
import { BOOK_FILE_EXTENSIONS } from "@lesefluss/book-import";
import type { OriginalsBackend } from "../../originals/paths";
import { type CopyOptions, copyNative, copyWeb, type StreamedPart } from "../../originals/stream";
import { openWebFilePicker, pickOrCancel } from "./pick-dialog";
import type { PickedFileInfo } from "./plan-import";
import { readNativeFile, readWebFile } from "./read-file";

/** A picked file not read yet: small files are read whole, page files copied into the store. */
export type PickedFile = PickedFileInfo & {
	readWhole(): Promise<ArrayBuffer>;
	copyInto(backend: OriginalsBackend, options: CopyOptions): Promise<StreamedPart>;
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
					// Many file managers call a .cbz a plain zip; one not named .cbz is refused by name.
					"application/zip",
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
		};
	}

	const [file] = await openWebFilePicker((input) => {
		input.accept = BOOK_FILE_EXTENSIONS.map((ext) => `.${ext}`).join(",");
	});
	return {
		name: file.name,
		size: file.size,
		readWhole: () => readWebFile(file),
		copyInto: (backend, options) => copyWeb(file, backend, options),
	};
}
