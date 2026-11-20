import { sha256Hex } from "@lesefluss/core";

/**
 * Original files, content-addressed: `originals/<sha256>.<ext>` under
 * Directory.Data on native, under `/lesefluss` in OPFS on web. Two books
 * imported from the same file share one entry.
 */
export const ORIGINALS_DIR = "originals";

export type StoredFile = { name: string; modifiedAt: number };

export interface OriginalsBackend {
	has(name: string): Promise<boolean>;
	/** All or nothing: a crash mid-write never leaves a file under `name`. */
	write(name: string, bytes: ArrayBuffer): Promise<void>;
	read(name: string): Promise<ArrayBuffer>;
	remove(name: string): Promise<void>;
	list(): Promise<StoredFile[]>;
}

export async function sha256OfBytes(bytes: ArrayBuffer): Promise<string> {
	if (globalThis.crypto?.subtle) {
		const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
		return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
	}
	return sha256Hex(new Uint8Array(bytes));
}

export function originalName(sha256: string, extension: string): string {
	const ext = /^[a-z0-9]{1,8}$/.test(extension) ? extension : "bin";
	return `${sha256}.${ext}`;
}

export function pathOfName(name: string): string {
	return `${ORIGINALS_DIR}/${name}`;
}

/** The entry name of a content-addressed path; null for a pre-3.0 `books/<id>.<ext>` path. */
export function nameOfPath(path: string): string | null {
	const prefix = `${ORIGINALS_DIR}/`;
	return path.startsWith(prefix) && !path.includes("/", prefix.length)
		? path.slice(prefix.length)
		: null;
}
