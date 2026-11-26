import { sha256Hex } from "@lesefluss/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/**
 * Original files, content-addressed: `originals/<sha256>.<ext>` under
 * Directory.Data on native, under `/lesefluss` in OPFS on web. Two books
 * imported from the same file share one entry.
 */
export const ORIGINALS_DIR = "originals";

export type StoredFile = { name: string; modifiedAt: number };

/** A content-addressed file store: the blobs store and the base of the originals store. */
export interface FileStore {
	/** With `size`, a file of any other size counts as missing: it is damaged. */
	has(name: string, size?: number): Promise<boolean>;
	/** All or nothing: a crash mid-write never leaves a file under `name`. */
	write(name: string, bytes: ArrayBuffer): Promise<void>;
	read(name: string): Promise<ArrayBuffer>;
	remove(name: string): Promise<void>;
	list(): Promise<StoredFile[]>;
}

/**
 * A write in progress under a private `.part` name. Only `commit` gives it a
 * store name, so no reader ever sees a half-written file under one.
 */
export interface PartWriter {
	append(chunk: Uint8Array): Promise<void>;
	commit(name: string): Promise<void>;
	abort(): Promise<void>;
}

/** Random access to one stored file; a read that cannot return exactly `length` bytes rejects. */
export type ByteSource = {
	readonly size: number;
	read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
};

export interface OriginalsBackend extends FileStore {
	begin(): Promise<PartWriter>;
	size(name: string): Promise<number>;
	readRange(name: string, offset: number, length: number): Promise<Uint8Array>;
	open(name: string): Promise<ByteSource>;
	/** `to` must not exist yet. */
	rename(from: string, to: string): Promise<void>;
}

export function partName(): string {
	return `incoming-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.part`;
}

export function isPartName(name: string): boolean {
	return name.endsWith(".part");
}

export async function sha256OfBytes(bytes: ArrayBuffer): Promise<string> {
	if (globalThis.crypto?.subtle) {
		const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
		return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
	}
	return sha256Hex(new Uint8Array(bytes));
}

export type Sha256Hasher = { update(chunk: Uint8Array): void; hex(): string };

/** SHA-256 over chunks, equal to `sha256OfBytes` of the joined bytes. */
export function createSha256(): Sha256Hasher {
	const state = sha256.create();
	return {
		update: (chunk) => void state.update(chunk),
		hex: () => bytesToHex(state.digest()),
	};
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
