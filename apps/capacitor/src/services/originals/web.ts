import { originalsDirectory } from "../db/driver/web/opfs-layout";
import { type OriginalsBackend, type PartWriter, partName, type StoredFile } from "./paths";

type Writable = {
	write(data: Uint8Array<ArrayBuffer>): Promise<void>;
	close(): Promise<void>;
	abort(): Promise<void>;
};

type WritableHandle = FileSystemFileHandle & {
	createWritable?: () => Promise<Writable>;
	move?: (dir: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

function isNotFound(err: unknown): boolean {
	return (err as DOMException | null)?.name === "NotFoundError";
}

type DirectoryOf = (create: boolean) => Promise<FileSystemDirectoryHandle | null>;

async function fileOf(directory: DirectoryOf, name: string): Promise<File> {
	const dir = await directory(false);
	if (!dir) throw new Error(`${name} not found`);
	return (await dir.getFileHandle(name)).getFile();
}

async function sliceOf(file: Blob, offset: number, length: number): Promise<Uint8Array> {
	const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
	if (bytes.byteLength !== length) throw new Error("FILE_READ_FAILED");
	return bytes;
}

/** A content-addressed file store in one OPFS directory. */
export const opfsFileStore = (directory: DirectoryOf): OriginalsBackend => {
	async function begin(): Promise<PartWriter> {
		const dir = await directory(true);
		if (!dir) throw new Error("OPFS unavailable");
		const part = partName();
		const handle = (await dir.getFileHandle(part, { create: true })) as WritableHandle;
		let writable: Writable | null = null;
		const discard = async () => {
			await writable?.abort().catch(() => {});
			writable = null;
			await dir.removeEntry(part).catch(() => {});
		};
		try {
			if (typeof handle.createWritable !== "function" || typeof handle.move !== "function") {
				throw new Error("OPFS createWritable or move unsupported");
			}
			writable = await handle.createWritable();
		} catch (err) {
			await discard();
			throw err;
		}
		return {
			async append(chunk) {
				if (!writable) throw new Error("write closed");
				await writable.write(chunk as Uint8Array<ArrayBuffer>);
			},
			async commit(name) {
				if (!writable) throw new Error("write closed");
				await writable.close();
				writable = null;
				await handle.move?.(dir, name);
			},
			abort: discard,
		};
	}

	return {
		async has(name, size) {
			const dir = await directory(false);
			if (!dir) return false;
			try {
				const handle = await dir.getFileHandle(name);
				return size === undefined || (await handle.getFile()).size === size;
			} catch (err) {
				if (isNotFound(err)) return false;
				throw err;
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
		async size(name) {
			return (await fileOf(directory, name)).size;
		},
		async readRange(name, offset, length) {
			return sliceOf(await fileOf(directory, name), offset, length);
		},
		async open(name) {
			const file = await fileOf(directory, name);
			return {
				size: file.size,
				read: (offset, length) => sliceOf(file, offset, length),
			};
		},
		async rename(from, to) {
			const dir = await directory(false);
			if (!dir) throw new Error(`${from} not found`);
			const handle = (await dir.getFileHandle(from)) as WritableHandle;
			if (typeof handle.move !== "function") throw new Error("OPFS move unsupported");
			await handle.move(dir, to);
		},
		async read(name) {
			return (await fileOf(directory, name)).arrayBuffer();
		},
		async remove(name) {
			const dir = await directory(false);
			try {
				await dir?.removeEntry(name);
			} catch (err) {
				if (!isNotFound(err)) throw err;
			}
		},
		async list() {
			const dir = await directory(false);
			if (!dir) return [];
			const out: StoredFile[] = [];
			const entries = dir as unknown as AsyncIterable<[string, FileSystemHandle]> & {
				entries(): AsyncIterable<[string, FileSystemHandle]>;
			};
			for await (const [name, handle] of entries.entries()) {
				if (handle.kind !== "file") continue;
				const file = await (handle as FileSystemFileHandle).getFile();
				out.push({ name, modifiedAt: file.lastModified });
			}
			return out;
		},
	};
};

export const webBackend = opfsFileStore(originalsDirectory);

/** A stored original as the OPFS file itself, handed on without reading it into memory. */
export const webOriginalFile = (name: string) => fileOf(originalsDirectory, name);
