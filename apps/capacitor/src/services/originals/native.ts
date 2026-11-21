import { Directory, Filesystem } from "@capacitor/filesystem";
import { arrayBufferToBase64 } from "@lesefluss/book-import";
import { readNativeFile } from "../book-import/sources/read-file";
import { ORIGINALS_DIR, type OriginalsBackend } from "./paths";

/**
 * A multiple of 3 so each slice base64-encodes without interior padding and
 * the appended chunks stay one valid file; bounds the base64 string at ~4MB.
 */
const CHUNK_BYTES = 3 * 1024 * 1024;

/** A content-addressed file store in one `Directory.Data` subdirectory. */
export const dataDirFileStore = (dir: string): OriginalsBackend => {
	const pathOfName = (name: string) => `${dir}/${name}`;
	return {
		async has(name) {
			try {
				await Filesystem.stat({ path: pathOfName(name), directory: Directory.Data });
				return true;
			} catch {
				return false;
			}
		},
		async write(name, bytes) {
			const part = `${pathOfName(name)}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.part`;
			await Filesystem.mkdir({
				path: dir,
				directory: Directory.Data,
				recursive: true,
			}).catch(() => {});
			try {
				for (let offset = 0; offset < bytes.byteLength || offset === 0; offset += CHUNK_BYTES) {
					const data = arrayBufferToBase64(bytes.slice(offset, offset + CHUNK_BYTES));
					if (offset === 0)
						await Filesystem.writeFile({ path: part, data, directory: Directory.Data });
					else await Filesystem.appendFile({ path: part, data, directory: Directory.Data });
				}
				await Filesystem.rename({ from: part, to: pathOfName(name), directory: Directory.Data });
			} catch (err) {
				await Filesystem.deleteFile({ path: part, directory: Directory.Data }).catch(() => {});
				throw err;
			}
		},
		async read(name) {
			const { uri } = await Filesystem.getUri({
				path: pathOfName(name),
				directory: Directory.Data,
			});
			return readNativeFile(uri);
		},
		async remove(name) {
			await Filesystem.deleteFile({ path: pathOfName(name), directory: Directory.Data });
		},
		async list() {
			try {
				const { files } = await Filesystem.readdir({
					path: dir,
					directory: Directory.Data,
				});
				return files
					.filter((f) => f.type === "file")
					.map((f) => ({ name: f.name, modifiedAt: f.mtime }));
			} catch {
				return [];
			}
		},
	};
};

export const nativeBackend = dataDirFileStore(ORIGINALS_DIR);
