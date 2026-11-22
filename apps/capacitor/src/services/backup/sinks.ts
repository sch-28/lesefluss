import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { backupDirectory, hasOpfsApi, removeBackupDirectory } from "../db/driver/web/opfs-layout";
import { downloadBlob } from "../export";
import type { ArchiveSink } from "./archive-client";

export interface BackupSink extends ArchiveSink {
	/** Drops a half-written or no longer wanted file. */
	discard(): Promise<void>;
	/** Resolves false when the user dismissed the share sheet. */
	deliver(): Promise<boolean>;
}

const ZIP_MIME = "application/zip";

async function removeOpfsBackup(fileName: string): Promise<void> {
	if (!hasOpfsApi()) return;
	try {
		await (await backupDirectory(false))?.removeEntry(fileName);
	} catch {
		// Nothing there: the archive was held in memory, or never written.
	}
}

/**
 * A downloaded zip stays in OPFS until the next app start, so the page can offer it
 * again; after that it only takes library-sized space.
 */
export async function removeStoredWebBackups(): Promise<void> {
	if (hasOpfsApi()) await removeBackupDirectory();
}

/** The archive arrives as one file, on disk in OPFS where the worker could write it there. */
export function createWebSink(fileName: string): BackupSink {
	let file: Blob | null = null;
	return {
		format: "file",
		async append() {},
		async close(finished) {
			if (!finished) throw new Error("Backup archive came back empty");
			file = finished;
		},
		async discard() {
			file = null;
			await removeOpfsBackup(fileName);
		},
		async deliver() {
			if (!file) throw new Error("Backup is not finished");
			// Wrapping keeps an OPFS file on disk: the Blob only references it.
			downloadBlob(new Blob([file], { type: ZIP_MIME }), fileName, ZIP_MIME);
			return true;
		},
	};
}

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

/** The archive arrives in base64 pieces (encoded off the main thread) and is appended to a cache file. */
export function createNativeSink(fileName: string): BackupSink {
	const target = { path: fileName, directory: Directory.Cache };
	let started = false;
	return {
		format: "base64",
		async append(pieces) {
			for (const data of pieces) {
				if (started) {
					await Filesystem.appendFile({ ...target, data });
				} else {
					await clearOldBackups();
					await Filesystem.writeFile({ ...target, data });
					started = true;
				}
			}
		},
		async close() {},
		async discard() {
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
