import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { arrayBufferToBase64 } from "@lesefluss/book-import";
import { readNativeFile } from "../book-import/sources/read-file";
import {
	type ByteSource,
	ORIGINALS_DIR,
	type OriginalsBackend,
	type PartWriter,
	partName,
} from "./paths";

/**
 * A multiple of 3 so each slice base64-encodes without interior padding and
 * the appended chunks stay one valid file; bounds the base64 string at ~4MB.
 */
const CHUNK_BYTES = 3 * 1024 * 1024;

const READ_TIMEOUT_MS = 60_000;

/**
 * One range of a file over the WebView's local server: an explicit
 * `bytes=a-b` range, read up to `length`, then cancel. Never HEAD and never a
 * suffix range: the local server buffers the whole file for either (spike 262 E1).
 * The answer must name the range asked for and, when `size` is given, that
 * file size, so a read never hands back bytes of the wrong place or file.
 */
async function fetchRange(
	uri: string,
	offset: number,
	length: number,
	{ size, signal }: { size?: number; signal?: AbortSignal } = {},
): Promise<Uint8Array> {
	const out = new Uint8Array(length);
	if (length === 0) return out;
	const controller = new AbortController();
	const stop = () => controller.abort();
	const timer = setTimeout(stop, READ_TIMEOUT_MS);
	if (signal?.aborted) stop();
	signal?.addEventListener("abort", stop, { once: true });
	try {
		const res = await fetch(Capacitor.convertFileSrc(uri), {
			headers: { Range: `bytes=${offset}-${offset + length - 1}` },
			signal: controller.signal,
		});
		if (res.status !== 206 || !res.body || !isRangeOf(res, offset, size)) {
			await res.body?.cancel().catch(() => {});
			throw new Error("FILE_READ_FAILED");
		}
		const reader = res.body.getReader();
		let filled = 0;
		try {
			while (filled < length) {
				const { done, value } = await reader.read();
				if (done) break;
				const take = Math.min(value.byteLength, length - filled);
				out.set(value.subarray(0, take), filled);
				filled += take;
			}
		} finally {
			await reader.cancel().catch(() => {});
		}
		if (filled < length) throw new Error("FILE_READ_FAILED");
		return out;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", stop);
	}
}

function isRangeOf(res: Response, offset: number, size: number | undefined): boolean {
	const match = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("Content-Range")?.trim() ?? "");
	if (!match) return false;
	return Number(match[1]) === offset && (size === undefined || Number(match[2]) === size);
}

/** `length` bytes at `offset` of a file under `Directory.Data`. */
export async function readDataRange(
	path: string,
	offset: number,
	length: number,
): Promise<Uint8Array> {
	const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
	return fetchRange(uri, offset, length);
}

/** A file under `Directory.Data` read by ranges, its URI and size looked up once. */
export async function openDataFile(path: string): Promise<ByteSource> {
	const [{ uri }, size] = await Promise.all([
		Filesystem.getUri({ path, directory: Directory.Data }),
		dataFileSize(path),
	]);
	return {
		size,
		read: (offset, length, signal) => fetchRange(uri, offset, length, { size, signal }),
	};
}

export async function dataFileSize(path: string): Promise<number> {
	return (await Filesystem.stat({ path, directory: Directory.Data })).size;
}

/** A content-addressed file store in one `Directory.Data` subdirectory. */
export const dataDirFileStore = (dir: string): OriginalsBackend => {
	const pathOfName = (name: string) => `${dir}/${name}`;
	const sizeOf = (name: string) => dataFileSize(pathOfName(name));

	async function begin(): Promise<PartWriter> {
		const part = pathOfName(partName());
		await Filesystem.mkdir({ path: dir, directory: Directory.Data, recursive: true }).catch(
			() => {},
		);
		let pending: Uint8Array[] = [];
		let pendingBytes = 0;
		let started = false;
		const writeSlice = async (bytes: Uint8Array) => {
			const data = arrayBufferToBase64(
				bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
			);
			if (!started) await Filesystem.writeFile({ path: part, data, directory: Directory.Data });
			else await Filesystem.appendFile({ path: part, data, directory: Directory.Data });
			started = true;
		};
		const flush = async (all: boolean) => {
			if (pendingBytes < CHUNK_BYTES && !all) return;
			const joined = new Uint8Array(pendingBytes);
			let at = 0;
			for (const chunk of pending) {
				joined.set(chunk, at);
				at += chunk.byteLength;
			}
			const cut = all ? joined.byteLength : joined.byteLength - (joined.byteLength % CHUNK_BYTES);
			for (let offset = 0; offset < cut; offset += CHUNK_BYTES) {
				await writeSlice(joined.subarray(offset, Math.min(offset + CHUNK_BYTES, cut)));
			}
			pending = cut < joined.byteLength ? [joined.slice(cut)] : [];
			pendingBytes = joined.byteLength - cut;
		};
		return {
			async append(chunk) {
				pending.push(chunk.slice());
				pendingBytes += chunk.byteLength;
				await flush(false);
			},
			async commit(name) {
				await flush(true);
				if (!started) await writeSlice(new Uint8Array(0));
				await Filesystem.rename({ from: part, to: pathOfName(name), directory: Directory.Data });
			},
			async abort() {
				pending = [];
				await Filesystem.deleteFile({ path: part, directory: Directory.Data }).catch(() => {});
			},
		};
	}

	return {
		async has(name, size) {
			try {
				const actual = await sizeOf(name);
				return size === undefined || actual === size;
			} catch {
				return false;
			}
		},
		begin,
		async write(name, bytes) {
			const writer = await begin();
			try {
				await writer.append(new Uint8Array(bytes));
				await writer.commit(name);
			} catch (err) {
				await writer.abort();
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
		size: sizeOf,
		readRange: (name, offset, length) => readDataRange(pathOfName(name), offset, length),
		open: (name) => openDataFile(pathOfName(name)),
		rename: (from, to) =>
			Filesystem.rename({ from: pathOfName(from), to: pathOfName(to), directory: Directory.Data }),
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
