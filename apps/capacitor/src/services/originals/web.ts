import { originalsDirectory } from "../db/driver/web/opfs-layout";
import type { OriginalsBackend, StoredFile } from "./paths";

type WritableHandle = FileSystemFileHandle & {
	createWritable?: () => Promise<{
		write(data: ArrayBuffer): Promise<void>;
		close(): Promise<void>;
		abort(): Promise<void>;
	}>;
	move?: (dir: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

function isNotFound(err: unknown): boolean {
	return (err as DOMException | null)?.name === "NotFoundError";
}

type DirectoryOf = (create: boolean) => Promise<FileSystemDirectoryHandle | null>;

/** A content-addressed file store in one OPFS directory. */
export const opfsFileStore = (directory: DirectoryOf): OriginalsBackend => ({
	async has(name) {
		const dir = await directory(false);
		if (!dir) return false;
		try {
			await dir.getFileHandle(name);
			return true;
		} catch (err) {
			if (isNotFound(err)) return false;
			throw err;
		}
	},
	async write(name, bytes) {
		const dir = await directory(true);
		if (!dir) throw new Error("OPFS unavailable");
		// Written under a private name and moved into place, so no other save or
		// tab ever sees a half-written file under the hash name.
		const part = `${name}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.part`;
		const handle = (await dir.getFileHandle(part, { create: true })) as WritableHandle;
		try {
			if (typeof handle.createWritable !== "function" || typeof handle.move !== "function") {
				throw new Error("OPFS createWritable or move unsupported");
			}
			const writable = await handle.createWritable();
			try {
				await writable.write(bytes);
				await writable.close();
			} catch (err) {
				await writable.abort().catch(() => {});
				throw err;
			}
			await handle.move(dir, name);
		} catch (err) {
			await dir.removeEntry(part).catch(() => {});
			throw err;
		}
	},
	async read(name) {
		const dir = await directory(false);
		if (!dir) throw new Error(`${name} not found`);
		const file = await (await dir.getFileHandle(name)).getFile();
		return file.arrayBuffer();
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
});

export const webBackend = opfsFileStore(originalsDirectory);
