import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { arrayBufferToBase64 } from "@lesefluss/book-import";
import { downloadBlob } from "../export";

/** Where the zip's bytes go while it is written, and how the finished file reaches the user. */
export interface BackupSink {
	write(chunk: Uint8Array): Promise<void>;
	close(): Promise<void>;
	/** Drops a half-written file after a cancel or a failure. */
	discard(): Promise<void>;
	/** Resolves false when the user dismissed the share sheet. */
	deliver(): Promise<boolean>;
}

const ZIP_MIME = "application/zip";

/** Folding parts into a Blob every few MB lets the browser page a large archive out to disk. */
const WEB_FOLD_BYTES = 8 * 1024 * 1024;

export function createWebSink(fileName: string): BackupSink {
	const blobs: Blob[] = [];
	let parts: Uint8Array[] = [];
	let partBytes = 0;
	let file: Blob | null = null;
	const fold = () => {
		if (parts.length === 0) return;
		blobs.push(new Blob(parts as BlobPart[]));
		parts = [];
		partBytes = 0;
	};
	return {
		async write(chunk) {
			parts.push(chunk);
			partBytes += chunk.length;
			if (partBytes >= WEB_FOLD_BYTES) fold();
		},
		async close() {
			fold();
			file = new Blob(blobs, { type: ZIP_MIME });
			blobs.length = 0;
		},
		async discard() {
			parts = [];
			blobs.length = 0;
			file = null;
		},
		async deliver() {
			if (!file) throw new Error("Backup is not finished");
			downloadBlob(file, fileName, ZIP_MIME);
			return true;
		},
	};
}

/**
 * A multiple of 3, so every flush base64-encodes without interior padding and the
 * appended pieces decode back into one valid file (see writeFileInChunks).
 */
const NATIVE_FLUSH_BYTES = 3 * 1024 * 1024;

const BACKUP_FILE = /^lesefluss-backup-.*\.zip$/;

/** Each backup is library-sized and named by date, so without this the cache would hold one per backup day. */
async function clearOldBackups(): Promise<void> {
	const listing = await Filesystem.readdir({ path: "", directory: Directory.Cache }).catch(
		() => null,
	);
	for (const file of listing?.files ?? []) {
		if (!BACKUP_FILE.test(file.name)) continue;
		await Filesystem.deleteFile({ path: file.name, directory: Directory.Cache }).catch(
			() => undefined,
		);
	}
}

export function createNativeSink(fileName: string): BackupSink {
	const target = { path: fileName, directory: Directory.Cache };
	let pending: Uint8Array[] = [];
	let pendingBytes = 0;
	let started = false;

	const take = (count: number): Uint8Array => {
		const out = new Uint8Array(count);
		let filled = 0;
		while (filled < count) {
			const head = pending[0];
			const need = count - filled;
			if (head.length <= need) {
				out.set(head, filled);
				filled += head.length;
				pending.shift();
			} else {
				out.set(head.subarray(0, need), filled);
				pending[0] = head.subarray(need);
				filled += need;
			}
		}
		pendingBytes -= count;
		return out;
	};
	const flush = async (count: number) => {
		if (count === 0 && started) return;
		const data = arrayBufferToBase64(take(count).buffer as ArrayBuffer);
		if (started) {
			await Filesystem.appendFile({ ...target, data });
		} else {
			await clearOldBackups();
			await Filesystem.writeFile({ ...target, data });
		}
		started = true;
	};

	return {
		async write(chunk) {
			pending.push(chunk);
			pendingBytes += chunk.length;
			while (pendingBytes >= NATIVE_FLUSH_BYTES) await flush(NATIVE_FLUSH_BYTES);
		},
		async close() {
			await flush(pendingBytes);
		},
		async discard() {
			pending = [];
			pendingBytes = 0;
			await Filesystem.deleteFile(target).catch(() => undefined);
		},
		async deliver() {
			const { uri } = await Filesystem.getUri(target);
			try {
				await Share.share({ files: [uri], dialogTitle: "Save backup" });
				return true;
			} catch (err) {
				if (err instanceof Error && /cancel/i.test(err.message)) return false;
				throw err;
			}
		},
	};
}
