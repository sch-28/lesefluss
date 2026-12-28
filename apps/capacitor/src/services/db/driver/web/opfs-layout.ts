/**
 * OPFS layout of the web build. The SQLite pool owns `/lesefluss/sahpool`
 * (every file in it is managed by the VFS); other stores (original EPUBs,
 * image blobs, the backup export's temp file) go next to it under `/lesefluss`,
 * never inside it, so a data reset removes them too.
 */
const OPFS_ROOT_DIR = "lesefluss";
export const SAHPOOL_DIRECTORY = `/${OPFS_ROOT_DIR}/sahpool`;
export const SAHPOOL_VFS_NAME = "lesefluss-sahpool";
export const OPFS_DB_FILE = "/leseflussSQLite.db";

/**
 * Exists once the OPFS database is the library's real store: written after a
 * verified move from the legacy store, or before a new user's first write. While
 * it is missing, the legacy IndexedDB store is the source of truth.
 */
const ACTIVE_MARKER = "opfs-active";
const BACKUP_DIR = "backups";
const ORIGINALS_DIR = "originals";
const BLOBS_DIR = "blobs";
const DICTIONARIES_DIR = "dictionaries";
export const MUSIC_DIR = "music";

export function hasOpfsApi(): boolean {
	return typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";
}

async function rootDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	const opfs = await navigator.storage.getDirectory();
	try {
		return await opfs.getDirectoryHandle(OPFS_ROOT_DIR, { create });
	} catch (err) {
		if ((err as DOMException).name === "NotFoundError") return null;
		throw err;
	}
}

async function childDirectory(
	name: string,
	create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
	const dir = await rootDir(create);
	if (!dir) return null;
	try {
		return await dir.getDirectoryHandle(name, { create });
	} catch (err) {
		if ((err as DOMException).name === "NotFoundError") return null;
		throw err;
	}
}

/** `/lesefluss/backups`; null when it does not exist and `create` is false. */
export function backupDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	return childDirectory(BACKUP_DIR, create);
}

/** A file another tab is still writing stays: it cannot be removed while its handle is open. */
export async function removeBackupDirectory(): Promise<void> {
	try {
		await (await rootDir(false))?.removeEntry(BACKUP_DIR, { recursive: true });
	} catch {
		// Not there, or in use by a running export.
	}
}

/** `/lesefluss/originals`; null when it does not exist and `create` is false. */
export function originalsDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	return childDirectory(ORIGINALS_DIR, create);
}

/** `/lesefluss/blobs`, the book images keyed by sha256; null when absent and `create` is false. */
export function blobsDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	return childDirectory(BLOBS_DIR, create);
}

export function dictionariesDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	return childDirectory(DICTIONARIES_DIR, create);
}

/** `/lesefluss/music`, the downloaded piano pieces; null when absent and `create` is false. */
export function musicDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	return childDirectory(MUSIC_DIR, create);
}

export async function removeMusicDirectory(): Promise<void> {
	if (!(await musicDirectory(false))) return;
	await (await rootDir(false))?.removeEntry(MUSIC_DIR, { recursive: true });
}

export async function hasActiveMarker(): Promise<boolean> {
	const dir = await rootDir(false);
	if (!dir) return false;
	try {
		await dir.getFileHandle(ACTIVE_MARKER);
		return true;
	} catch (err) {
		if ((err as DOMException).name === "NotFoundError") return false;
		throw err;
	}
}

export async function writeActiveMarker(): Promise<void> {
	const dir = await rootDir(true);
	await dir?.getFileHandle(ACTIVE_MARKER, { create: true });
}

/** Removes the whole `/lesefluss` directory: the database pool and the marker. */
export async function removeOpfsRoot(): Promise<void> {
	const opfs = await navigator.storage.getDirectory();
	try {
		await opfs.removeEntry(OPFS_ROOT_DIR, { recursive: true });
	} catch (err) {
		if ((err as DOMException).name !== "NotFoundError") throw err;
	}
}
